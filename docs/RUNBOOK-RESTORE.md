# Runbook: Datenbank-Restore (Postgres) + RTO/RPO

> Stand 2026-06-20. Wiederherstellung der Produktions-Persistenz nach Datenverlust,
> -korruption oder Instanz-/Region-Ausfall. Voraussetzung im Hosting ist Managed Postgres
> (`DATABASE_URL`, `render.yaml databases:`); einen Dateispeicher gibt es nicht mehr. Quelle: `docs/strategy/p0-1-datenhaltung.md`
> Abschnitt 4.4-4.5. Konvention: Deutsch ohne Umlaute.

---

## 0. ZUERST LESEN

- **Original NIE ueberschreiben.** Jeder Restore legt eine **neue** Instanz an. Die
  geschaedigte Instanz bleibt fuer Forensik stehen (Ursache, Umfang, Zeitpunkt). Erst nach
  bestaetigter Verifikation (Abschnitt 7) wird produktiv umgeschaltet.
- **Repo-Split beachten.** Der Live-Dienst Hermes deployt `sundartha/hermes`, Zweig `master`, Auto-Deploy aus
  (Antonio oder Jonas startet den Workflow `ausrollen`). Ein "Redeploy" nach dem Umhaengen der DB muss auf diesem Service laufen. Details: `README.md`, Abschnitt „Deploy-Realität (Repo-Split)".
- **Secret-frei arbeiten.** `DATABASE_URL` ist ein Secret (Internal Connection String).
  Nie in Logs, Tickets, Chat oder Commits kopieren. Nur ueber das Render-Dashboard / die
  Env-Var setzen.
- **Rolle pruefen (fail-closed).** Die App-Rolle hinter `DATABASE_URL` MUSS **non-superuser
  und NOBYPASSRLS** sein, sonst greift FORCE-RLS nicht. **Hermes startet dann trotzdem**, nur
  Web-Login und Portal fallen weg (`[F5]` im Log, `src/kundenkonto/portal-pool.ts`). Ein laufender
  Prozess beweist also keine sichere Rolle, das tut nur die SQL-Pruefung. Eine frisch
  wiederhergestellte Instanz kann eine andere Eigentuemer-/Rolle-Konstellation haben -> Abschnitt 4 Schritt 4.

---

## 1. RTO/RPO-Zielwerte

**Annahmen:** kleines Datenvolumen (Single-/Few-Tenant) -> Restore ist provider-dominiert,
nicht datenmengen-dominiert. Telefonie ist der kritische Pfad: DB-Verlust beim Boot ->
Prozess-Exit (`src/store/eingang.ts`, `DATABASE_URL` + Init-Fehler -> `process.exit(1)`).
Wertvollste Daten: **`audit_log`** (immutable, append-only) und **`usage_event`**
(append-only Billing-Ledger).

| Szenario | RPO (taegl. Backup) | RPO (PITR) | RTO (Ziel) | Bemerkung |
|---|---|---|---|---|
| a) versehentl. DELETE / Daten-Korruption (App-Bug) | bis 24 h | **< 5 min** | 30-60 min | Eigentlicher PITR-Business-Case (Billing/Audit). |
| b) DB-Instanz-Verlust | bis 24 h | < 5 min | 30-90 min | Neue Instanz + neue `DATABASE_URL` + Redeploy. |
| c) Region-/Provider-Ausfall | bis 24 h (off-region-Export) | ~24 h (WAL meist regional) | **4-8 h** | PITR hilft hier NICHT allein -> off-region-Export noetig (Abschnitt 10). |

**Zielvorgabe (verbindlich):**

- **RPO-Ziel = 5 min** (verlangt PITR) — **Pflicht vor echtem Zahlungsverkehr und echtem
  Multi-Tenant** (Billing/Audit duerfen nicht bis zu 24 h verlieren).
- **RPO-Minimum (Uebergang) = 24 h** (taegliches Managed-Backup) — akzeptabel nur im
  Owner-Prototyp ohne echte Zahlungen.
- **RTO-Ziel = 60 min** fuer a/b. **RTO-Maximum = 8 h** fuer c (Region/Provider).
- **Zusatzkontrolle gegen c:** woechentlicher, verschluesselter `pg_dump`-Export in eine
  zweite Region / einen Objektspeicher (Abschnitt 10).

> **PITR-Retention haengt am Workspace-Plan**, nicht am DB-Plan (Hobby ~3 Tage, Pro
> ~7 Tage; Quellenlage leicht widerspruechlich). **Vor jeder RPO-Zusage im Dashboard
> verifizieren.** `basic-1gb` ist der kleinste DB-Plan mit PITR + logischen Backups.

---

## 2. Voraussetzungen (vor dem Restore bereitlegen)

1. Render-Dashboard-Zugang (Owner/Admin) zum Workspace mit der Produktions-DB.
2. Wissen, **welcher** Web-Service `sundartha/hermes` deployt (Abschnitt 0) — dort wird spaeter
   `DATABASE_URL` umgehaengt.
3. **Referenz-Row-Counts** der letzten gesunden Stunde, falls vorhanden (fuer Abschnitt 7).
   Wenn nicht vorhanden: Plausibilitaet statt exaktem Abgleich.
4. Bei Szenario a (PITR): den **Zielzeitpunkt unmittelbar VOR** dem schaedlichen Statement
   bestimmen (Abschnitt 5).

---

## 3. Entscheidung: welcher Pfad?

| Situation | Pfad |
|---|---|
| Daten noch da, aber durch ein DELETE/Update/Bug korrumpiert; Zeitpunkt bekannt | **5 — PITR** (praezise, minimaler Datenverlust) |
| DB-Instanz weg / unerreichbar / korrupt; Zeitpunkt egal, "letzter Stand reicht" | **4 — Managed-Backup** (juengstes Backup) |
| Ganze Region/Provider weg | **4 oder 10** (Backup falls Region zurueck; sonst off-region-`pg_dump`-Reimport) |
| Gar keine DB | **4 oder 10** (es gibt keinen Dateispeicher und keinen Reimport mehr) |

---

## 4. Pfad A — Restore aus Managed-Backup (Szenario b/c)

1. **Render-Dashboard -> Postgres-Instanz -> Tab "Backups".**
2. **Juengstes Backup VOR dem Schaden** waehlen -> **Restore**. Render legt damit eine
   **neue** Instanz an (das Original bleibt fuer Forensik bestehen — nicht loeschen).
3. Warten, bis die neue Instanz `available` ist. **Internal Connection String** der neuen
   Instanz kopieren (Secret — Abschnitt 0).
4. **Rolle pruefen/herstellen.** Sicherstellen, dass die App **nicht** als Superuser /
   `rolbypassrls` verbindet:
   ```sql
   -- gegen die wiederhergestellte Instanz, mit dem App-Rollennamen:
   SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '<app_user>';
   -- erwartet: rolsuper = f, rolbypassrls = f
   ```
   Falls die App-Rolle fehlt oder zu maechtig ist: non-superuser/NOBYPASSRLS-Rolle neu
   anlegen und `DATABASE_URL` auf deren Credentials setzen (sonst greift FORCE-RLS nicht, siehe Abschnitt 0).
5. **Lesende Rolle `hermes_system_leser` pruefen.** Rollen gelten fuer den ganzen Server und stehen in
   keinem `pg_dump`. Fehlt die Rolle, legt ein Neustart sie nicht wieder an, weil die Migration schon
   eingetragen ist.
   - **Vor jedem `pg_restore`** auf einen Server ohne diese Rolle (sonst bricht es mit
     `role "hermes_system_leser" does not exist` ab), oder wenn die Pruefung unten die Rolle oder die
     Mitgliedschaft vermisst, als Verwalter ausfuehren. Meldet die erste Zeile, dass die Rolle schon
     existiert, mit der zweiten weitermachen:
     ```sql
     CREATE ROLE hermes_system_leser NOLOGIN;
     GRANT hermes_system_leser TO "<app_user>" WITH INHERIT FALSE, SET TRUE;
     ```
   - `pg_restore` **ohne** `--no-privileges` aufrufen, sonst fehlt der Rolle das Leserecht.
   - **Danach pruefen**, in der wiederhergestellten Datenbank:
     ```sql
     SELECT pg_has_role('<app_user>', 'hermes_system_leser', 'SET')   AS darf_wechseln, -- erwartet: t
            pg_has_role('<app_user>', 'hermes_system_leser', 'USAGE') AS erbt;          -- erwartet: f
     SELECT p.tablename, has_any_column_privilege('hermes_system_leser', format('%I.%I', p.schemaname, p.tablename), 'SELECT') AS darf_lesen
       FROM pg_policies p WHERE p.policyname = 'system_leser' ORDER BY 1;
     -- erwartet: jede Tabelle aus den Migrationen mit der Regel system_leser, ueberall t
     SELECT has_table_privilege('hermes_system_leser', 'anruf_telnyx_stand', 'SELECT') AS liest_telnyx_stand; -- erwartet: t
     SELECT has_table_privilege('hermes_system_leser', 'anruf_kosten_gesamt', 'SELECT') AS liest_gesamtkosten; -- erwartet: t
     SELECT has_table_privilege('hermes_system_leser', 'kundenkennzahl', 'SELECT') AS liest_kundenkennzahl; -- erwartet: t
     SELECT has_column_privilege('hermes_system_leser', 'transcript_segment', 'text', 'SELECT') AS liest_gespraechstext; -- erwartet: f
     SELECT c.table_name, string_agg(c.column_name, ', ' ORDER BY c.column_name) AS lesbare_spalten
       FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name IN ('account', 'instanz_lebenszeichen', 'kundenmail', 'telnyx_preis', 'tenant')
        AND has_column_privilege('hermes_system_leser', format('%I.%I', c.table_schema, c.table_name), c.column_name, 'SELECT')
      GROUP BY 1 ORDER BY 1;
     -- erwartet: account               | created_at, tenant_id
     --           instanz_lebenszeichen | gemeldet_um, kennung
     --           kundenmail            | abo_kennung, alarmiert_at, angelegt_at, anlass, entfallen_at, freigegeben_at, id, tenant_id, versendet_at, vertragsschluss_at, zustellung_ab
     --           telnyx_preis          | genau, land, zielvorwahl
     --           tenant                | abo_zustand, id, status, stripe_plan_slug, stripe_subscription_id, timezone
     ```
     In `transcript_segment` darf die Rolle absichtlich nur `call_id` und `tenant_id` lesen. Fehlt dort das
     Recht, nur `GRANT SELECT (call_id, tenant_id) ON transcript_segment TO hermes_system_leser;` ausfuehren.
     Ein `GRANT SELECT` auf die ganze Tabelle gaebe die Gespraechstexte aller Kunden frei. Ist
     `liest_gespraechstext = t`, erst `REVOKE SELECT ON transcript_segment FROM hermes_system_leser;`, dann
     das `GRANT` von oben ausfuehren.
     `anruf_telnyx_stand` und `anruf_kosten_gesamt` sind Sichten und haben keine eigene Regel, deshalb die
     eigenen Abfragen. Ist `liest_telnyx_stand = f`, `GRANT SELECT ON anruf_telnyx_stand TO hermes_system_leser;`
     ausfuehren, ist `liest_gesamtkosten = f`, `GRANT SELECT ON anruf_kosten_gesamt TO hermes_system_leser;`.
     `kundenkennzahl` enthaelt nur Summen ohne Kundenbezug und hat ebenfalls keine Regel `system_leser`. Ist
     `liest_kundenkennzahl = f`, `GRANT SELECT ON kundenkennzahl TO hermes_system_leser;` ausfuehren.
     `account`, `instanz_lebenszeichen`, `telnyx_preis` und `tenant` haben keine Regel `system_leser`, dort begrenzt allein das Recht je Spalte.
     `kundenmail` hat die Regel, aber ebenfalls nur ein Recht je Spalte: nie Empfaenger, Betreff, Text, Daten oder Anhang. Fehlt
     eine der erwarteten Spalten oder die ganze Zeile, den passenden Befehl ausfuehren:
     ```sql
     GRANT SELECT (tenant_id, created_at) ON account TO hermes_system_leser;
     GRANT SELECT (kennung, gemeldet_um) ON instanz_lebenszeichen TO hermes_system_leser;
     GRANT SELECT (id, tenant_id, abo_kennung, anlass, vertragsschluss_at, freigegeben_at, angelegt_at, zustellung_ab, versendet_at, entfallen_at, alarmiert_at) ON kundenmail TO hermes_system_leser;
     GRANT SELECT (land, zielvorwahl, genau) ON telnyx_preis TO hermes_system_leser;
     GRANT SELECT (id, status, abo_zustand, stripe_plan_slug, stripe_subscription_id, timezone) ON tenant TO hermes_system_leser;
     ```
     Ein `GRANT SELECT` auf die ganze Tabelle gaebe E-Mail-Adressen, Mailtexte, Anmeldekennungen und private
     Nummern aller Kunden frei. Stehen mehr Spalten da als erwartet, fuer die betroffene Tabelle erst
     `REVOKE SELECT ON <tabelle> FROM hermes_system_leser;`, dann das passende `GRANT` von oben ausfuehren.
     `erbt = t` ist gefaehrlich: Hermes saehe dann ohne Wechsel alle Kunden. Der Start bricht
     deshalb mit `exit 1` ab, und die Meldung nennt je erbendem Eintrag den fertigen Befehl. Nicht
     umhaengen, erst diese Befehle als Superuser ausfuehren. Laeuft Hermes noch nicht oder nennt die
     Meldung nur die Migration `system_leser`, liefert diese Abfrage dieselben Befehle:
     ```sql
     SELECT format('GRANT hermes_system_leser TO %I WITH INHERIT FALSE, SET TRUE GRANTED BY %I;',
                   pg_get_userbyid(m.member), pg_get_userbyid(m.grantor)) AS befehl
       FROM pg_auth_members m JOIN pg_roles s ON s.oid = m.roleid
      WHERE s.rolname = 'hermes_system_leser' AND m.inherit_option
        AND pg_has_role('<app_user>', m.member, 'USAGE');
     ```
     `GRANTED BY` nicht weglassen: Sonst entsteht ein zweiter Eintrag, und der erbende bleibt bestehen.
     Danach die Pruefung oben wiederholen, `erbt` muss `f` sein.
6. Weiter mit **Abschnitt 6 (Umhaengen)** — aber erst nach **Abschnitt 7 (Verifikation)**.

---

## 5. Pfad B — Restore via PITR (Szenario a)

PITR erlaubt das Zuruecksetzen auf einen **frei waehlbaren Zeitpunkt** (Sekundengenauigkeit
im Retention-Fenster). Der Trick ist, den Zielzeitpunkt **unmittelbar vor** dem schaedlichen
Statement zu treffen — sonst stellt man den Schaden mit wieder her.

1. **Zielzeitpunkt bestimmen.** `audit_log` ist append-only und laeuft ohne RLS — die
   sauberste Quelle fuer die Zeitachse. Gegen eine noch erreichbare Replik/Instanz (oder
   aus Anwendungs-Logs) den letzten "guten" Zeitpunkt suchen:
   ```sql
   -- Kontext rund um den Schaden (z.B. ein versehentliches Massen-DELETE):
   SELECT id, at, actor_sub, action, detail
   FROM audit_log
   ORDER BY at DESC
   LIMIT 50;
   ```
   Zielzeit `T` = **kurz vor** dem ersten schaedlichen `at`-Wert (z.B. eine Sekunde davor).
2. **Render-Dashboard -> Postgres-Instanz -> PITR / "Restore to point in time".**
   Zeitpunkt `T` (UTC) eingeben -> Restore. Auch das erzeugt eine **neue** Instanz.
3. Internal Connection String der neuen Instanz kopieren; **Rollen pruefen** wie in
   Abschnitt 4 Schritte 4 und 5.
4. Weiter mit **Abschnitt 6**, danach **Abschnitt 7** (dort wird `MAX(audit_log.at) <= T`
   geprueft — der direkte Beweis, dass `T` korrekt getroffen wurde).

> **Retention-Grenze:** Liegt `T` ausserhalb des PITR-Fensters (Workspace-Plan, Abschnitt 1),
> ist PITR nicht moeglich -> auf das juengste Managed-Backup im Fenster ausweichen (Pfad A)
> und den Restdatenverlust akzeptieren/dokumentieren.

---

## 6. Web-Service auf die neue Instanz umhaengen

1. **Render-Dashboard -> Web-Service (der `sundartha/hermes` deployt) -> Environment.**
2. **Erst den Verbindungsverteiler klaeren.** Ist `DATABASE_POOLER_URL` bei Render leer oder
   nicht gesetzt, weiter mit Schritt 3. Sonst nimmt Hermes daraus den Port (6432) und den Rest aus
   `DATABASE_URL`. Eine neue Instanz ohne Verteiler antwortet dort nicht, und Hermes wird **nicht
   gesund**. Einen der beiden Wege gehen:
   - **Im Notfall: `DATABASE_POOLER_URL` leeren.** Hermes spricht dann direkt mit der neuen
     Instanz. Hoechstens drei Server laufen lassen, sonst reichen die Verbindungen nicht.
   - **Oder den Verteiler an der neuen Instanz einschalten** (Dashboard -> neue Instanz ->
     Connection Pooling) und den Neustart der Datenbank abwarten, einige Minuten. `DATABASE_POOLER_URL`
     bleibt, wie sie ist. Noetig, wenn mehr als drei Server laufen muessen.
3. `DATABASE_URL` auf den **Internal Connection String der neuen Instanz** setzen: die direkte
   Adresse mit Port 5432, nie die des Verteilers.
4. Ohne `DATABASE_URL` startet Hermes nicht (`src/utils/pg-pool.ts`); `STORE_BACKEND` wird ignoriert.
5. **Manuellen Redeploy** ausloesen (Render: "Manual Deploy -> Deploy latest commit"). Der Start
   traegt jede Migrationsdatei mit Name und Pruefsumme in `schema_migrations` ein und fuehrt
   eingetragene Dateien **nicht erneut** aus. Ein erneuter Lauf gegen die wiederhergestellte
   Instanz veraendert vorhandene Daten nicht.
   - **Ein Neustart repariert nichts mehr:** ein von Hand entfernter oder beschaedigter
     Index, Trigger oder eine Spalte einer schon eingetragenen Migration kommt durch einen
     Neustart oder Redeploy nicht zurueck. Eine solche Reparatur geschieht bewusst und von
     Hand, nicht ueber den Start.
   - **Eine geaenderte Migrationsdatei stoppt den Start:** weicht die Pruefsumme einer
     eingetragenen Migration von der Datei ab, endet der Prozess mit Exit 1 und die Meldung
     nennt die Datei. Scheitert eine weitere Migration, nennt die Meldung ebenfalls die Datei
     und die Migration bleibt ohne Eintrag. Ein Eintrag in `schema_migrations`, zu dem es
     keine Datei gibt, steht nur im Log und haelt den Start nicht auf.
   - **Der erste Deploy kann mit Exit 1 enden:** gegen eine Datenbank ohne
     `schema_migrations` uebernimmt der Start alle Migrationsdateien in einer Transaktion.
     Scheitert sie, endet der Prozess mit Exit 1, die Meldung nennt die Migrationsdateien,
     und `schema_migrations` bleibt ungeschrieben. Den Deploy dann wiederholen.
   - **Ein Rollback auf den Stand vor dieser Aenderung wird nicht unterstuetzt:** der aeltere
     Code kennt `schema_migrations` nicht. Zurueck geht es nur ueber einen Restore
     (Abschnitt 4 oder 5).
   - **Migrieren geht nur ueber eine direkte Sitzungsverbindung** zur Datenbank.
   - Sobald `scripts/migrate.js` als `preDeployCommand` existiert (Strategie Phase C/D),
     laeuft die Migration + DB-Erreichbarkeitspruefung **vor** Go-Live; schlaegt sie fehl,
     bricht der Deploy ab und der **alte** Service laeuft weiter (kein Halb-Zustand).
   - Bis dahin migriert der Boot selbst (`oeffneSpeicher` in `src/store/eingang.ts`).
6. **Noch KEINEN Inbound-Traffic / keine Nummer freigeben** — zuerst Abschnitt 7.
7. **Blueprint nachziehen, vorher nichts freigeben.** `render.yaml` nennt weiter `hermes-db`: Der
   naechste Sync setzt einen geleerten Wert von `DATABASE_POOLER_URL` wieder, und ist die alte
   Instanz geloescht, legt er eine neue, leere an. Deshalb per Pull Request den Namen der neuen
   Instanz an beiden Stellen eintragen (`databases` und `fromDatabase` von `DATABASE_POOLER_URL`),
   Region und Version pruefen und `test/start/blueprint-wie-bei-render.test.js` anpassen. Die
   naechste Freigabe schaltet dann den Verteiler an der neuen Instanz ein, falls er noch aus ist:
   dafuer `docs/RUNBOOK-LAB-LIVE.md`, "Verbindungsverteiler einschalten", gehen.

> **Frische/leere DB (GAP-38):** eine Instanz ganz ohne Bestandsdaten heilt sich beim
> **ersten Boot selbst**, sofern `BOOTSTRAP_E164` (E.164 einer echten Provider-DID) und
> `BOOTSTRAP_PROVIDER` (`telnyx`) im Render-Dashboard gesetzt sind — der Boot legt
> Bootstrap-Tenant + aktive Nummer an, statt fail-closed mit `exit 1` abzubrechen. Das
> ersetzt den frueheren `preDeployCommand`, den Render auf `plan: free` nie ausgefuehrt hat.
> Erfolgsbeleg: die Log-Zeile `[bootstrap-heal] Leerer Store … geheilt` plus die
> Plattform-SMS an `PLATFORM_ALERT_SMS_TO`.
>
> **Ein Store mit Daten, aber ohne aktive Nummer wird NICHT geheilt** (Proliferations-Schutz;
> Log: `Proliferations-Schutz`). Das ist der Restore-Normalfall bei Teil-Wiederherstellung —
> dann manuell: `npm run bootstrap-tenant -- <e164> <provider>`.

---

## 7. Verifikation VOR Produktiv-Schaltung

> Reihenfolge: **erst lesen, dann Traffic.** Jeder Punkt muss gruen sein, bevor die
> Telefonnummer/Inbound wieder scharf geschaltet wird.

1. **Gesundheit:** `GET /healthz` -> `200 {"ok":true}`. Der Prozess lebt = pg-Init hat
   nicht mit `exit 1` abgebrochen (DB erreichbar, `hermes_system_leser` nicht
   geerbt). Superuser und BYPASSRLS zeigt das nicht, dafuer gilt die SQL-Pruefung aus Abschnitt 4 Schritt 4.
2. **Richtige Version:** Im Render-Log das `[boot] deployed commit=<sha>`-Banner gegen den
   erwarteten Commit pruefen (Render setzt `RENDER_GIT_COMMIT`). So ist eindeutig, welche
   Code-Version gegen die neue DB laeuft.
3. **Probe-Reads (lesend, ungefaehrlich):** `GET /api/state` (enthaelt bereits den neuesten
   Calls-Slice) und optional `GET /api/calls/:id` mit einer bekannten Call-ID liefern `200`
   mit plausiblem Inhalt (keine 500er, keine leeren Pflicht-Slices).
   **Achtung:** `GET /api/calls` ohne `:id` existiert nicht — `/api/calls` ist nur `POST`
   (loest einen Outbound-Call aus, `src/anrufe/routen/api-calls.ts`); NICHT zur Verifikation verwenden.
4. **Row-Counts gegen Referenz** (Abschnitt 2) — die geschaeftskritischen Tabellen:
   ```sql
   SELECT
     (SELECT count(*) FROM call)        AS calls,
     (SELECT count(*) FROM usage_event) AS usage_events,
     (SELECT count(*) FROM audit_log)   AS audit_rows,
     (SELECT count(*) FROM number)      AS numbers;
   ```
   Erwartung: nahe der letzten gesunden Referenz; bei PITR bewusst `< Stand vor Schaden`.
5. **PITR-Beweis (nur Pfad B):** Der juengste Audit-Eintrag liegt vor dem Zielzeitpunkt `T`:
   ```sql
   SELECT max(at) AS newest_audit FROM audit_log;  -- muss <= T sein
   ```
6. **Erst wenn 1-5 gruen sind:** Inbound / Telefonnummer wieder freigeben (die scharf
   schaltenden Env-Vars und ihre fail-closed Defaults stehen in `.env.example` und
   `src/config.ts` — das ist die einzige aktuelle Quelle).

---

## 8. Restore-Drill (quartalsweise, mit Stoppuhr)

Ziel: beweisen, dass der Pfad oben unter Zeitdruck funktioniert, und **Ist-RTO/RPO** gegen
die Zielwerte (Abschnitt 1) messen — bevor ein echter Vorfall die Probe ist.

1. **Wegwerf-Instanz** per Restore (Pfad A oder B) anlegen. **Prod-`DATABASE_URL` NICHT
   umstellen** — der Drill darf die Produktion nicht beruehren.
2. **Stoppuhr ab Schritt 1.** Restore + Verifikation (Abschnitt 7, Punkte 1-5 gegen die
   Restore-URL bzw. eine lokal mit der Restore-`DATABASE_URL` gestartete Instanz) durchziehen.
3. **Messen und eintragen:**
   - **Ist-RTO** = Zeit von "Restore gestartet" bis "Verifikation gruen".
   - **Ist-RPO** = Abstand vom Restore-Stand zum letzten gewuenschten Datenstand.
4. **Spiegeln gegen Ziel** (RTO 60 min a/b, RPO 5 min PITR). Abweichung -> Ursache + Massnahme.
5. **Aufraeumen:** Wegwerf-Instanz loeschen (vermeidet Restkosten).
6. **Ergebnis hier protokollieren:**

   | Datum | Pfad (A/B) | Ist-RTO | Ist-RPO | Ziel erreicht? | Notiz |
   |---|---|---|---|---|---|
   | _(leer — erster Drill ausstehend)_ | | | | | |

---

## 9. Kein Notfall-Reimport mehr

Es gibt keinen Dateispeicher und keinen Reimport einer alten Speicherdatei; Hermes laeuft nur auf Postgres.

---

## 10. Off-Region-Export (Zusatzkontrolle gegen Szenario c)

PITR und Managed-Backups liegen i.d.R. **in derselben Region** wie die DB und decken einen
Region-/Account-/Provider-Totalausfall **nicht** ab. Gegenmassnahme:

- **Woechentlicher, verschluesselter `pg_dump`-Export** in eine zweite Region / einen
  Objektspeicher. Deckt auch "Render-Account weg" ab (was PITR strukturell nicht kann).
- Restore-Weg im Ernstfall: frische pg-Instanz (ggf. bei anderem Provider) anlegen ->
  App-Rolle, `hermes_system_leser` und Mitgliedschaft anlegen (Abschnitt 4 Schritte 4 und 5) ->
  `pg_restore`/`psql` des juengsten Exports, ohne `--no-privileges` -> beide Rollen pruefen
  (Abschnitt 4 Schritte 4 und 5) -> Abschnitt 6-7.
- Automatisierung (Cron/Worker) ist noch offen; bis dahin manuell + im Drill (Abschnitt 8)
  mitpruefen.

---

## 11. Bekannte Grenzen / offene Punkte

- **PITR-Retention** haengt am Workspace-Plan (Abschnitt 1) — vor jeder RPO-Zusage im
  Dashboard verifizieren.
- **Migrations-Versionierung:** `schema_migrations` fuehrt je Migrationsdatei Nummer, Name
  und Pruefsumme. Ein Restore auf einen alten Stand bringt auch den alten Stand dieser
  Tabelle zurueck; der Start fuehrt danach nur die Dateien aus, die dort fehlen. Ein
  Neustart repariert beschaedigte, schon eingetragene Migrationen nicht mehr (Abschnitt 6,
  Schritt 5).
- **Migrationssperre:** `migrate()` (`src/db/migrate.ts`, `MIGRATION_LOCK_KEY`) haelt waehrend
  des ganzen Laufs eine Advisory-Sperre auf Sitzungsebene und gibt sie danach frei. Eine
  zweite Instanz meldet `Migrationssperre belegt` und wartet. Das setzt eine direkte
  Sitzungsverbindung voraus; ein Pooler im Transaktionsmodus (pgBouncer) trennt Sperre und
  Verbindung und ist fuer `DATABASE_URL` nicht zulaessig. Die Adresse des Verteilers gehoert nur in
  `DATABASE_POOLER_URL`; Migration, Abfragefrist und Startsperre laufen immer direkt.
- **Bereich und Frist der Migration:** `migrate()` stellt vor jeder Migrationsdatei den Bereich auf
  `BOOTSTRAP_TENANT_ID`. Die Uebernahme einer Datenbank ohne `schema_migrations` bricht nach
  `TAKEOVER_LOCK_TIMEOUT` (`src/db/migrate.ts`) ab, wenn eine andere Sitzung eine Tabelle haelt;
  der Start endet dann mit Exit 1 und nennt die Datei. Neu starten, sobald die andere Sitzung fertig ist.
- **Datenresidenz/DSGVO:** `region: frankfurt` ist technische Lokalisierung, keine
  Rechtsgarantie. Restore-Kopien/Exports unterliegen derselben Pruefung (ggf. Render-DPA).
- **Forensik vor Loeschung:** geschaedigte Original-Instanz erst nach Ursachen-Klaerung
  loeschen (sonst geht der Beweis fuer Umfang/Zeitpunkt verloren).

---

## 12. Querverweise

- `README.md` — Deploy-Realität (Live-Dienst deployt `sundartha/hermes`, Zweig `master`, Auto-Deploy aus).
- `.env.example` / `src/config.ts` — die scharf schaltenden Env-Vars + fail-closed Defaults.
- `STATUS.md` §1 — Postgres-Prod (non-superuser/NOBYPASSRLS + pgBouncer) als offenes Live-Gate.
- `docs/RELEASE-GATE-killer-test.md` — manuelles RLS-/Pooling-Gate vor Prod-Deploy.
- `STATUS-OFFENE-PHASEN.md` Abschnitt 3 — Betreiber-ToDo "Postgres prod:
  non-superuser/NOBYPASSRLS + pgBouncer (transaction mode), EU/DE".
- `scripts/migrate.js` (Phase C/D, geplant) — preDeploy-DB-Gate + Single-Point-of-Migration.
- `scripts/import-json-to-pg.js` (Phase G, geplant) — Notfall-Reimport (Abschnitt 9).

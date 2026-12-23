# Aufbewahrung und Aufräumläufe

Jede Zeile nennt Tabelle oder Archiv, was gelöscht wird und wo Frist und Aufräumlauf stehen. Werte stehen nur an der genannten Quelle.

## Einstellungen mit dem Wert 0

| Einstellung | Bedeutung von `0` | Quelle |
| --- | --- | --- |
| `RETENTION_DAYS` | Aufbewahrung aus: nichts wird gelöscht, beendete Anrufe, Benachrichtigungen und Action Items bleiben unbegrenzt liegen. | `.env.example`, `src/store/state-ops.js` (`pruneExpiredRecords`) |
| `DIAGNOSTIC_RETENTION_DAYS` | Diagnosemodus aus: kein Anruf wird neu markiert, bereits markierte Roh-Transkripte werden beim nächsten Lauf gelöscht. | `.env.example`, `src/diagnostic-retention.ts`, `src/store/state-ops.js` (`purgeExpiredDiagnosticTranscripts`) |
| `EVIDENCE_RETENTION_DAYS` | Zitate aus: es werden keine Zitate erhoben, vorhandene werden beim nächsten Lauf entfernt. | `.env.example`, `src/begriffe/call-result.ts`, `src/store/state-ops.js` (`purgeExpiredResultEvidence`) |
| `CONTRACT_END_RETENTION_DAYS` | Löschen nach Vertragsende aus: Name, private Nummer, Einstellungen, Profil, Termine und Newsletter-Empfänger bleiben unbegrenzt liegen. | `.env.example`, `src/store/vertragsende-daten.ts` |

Die ersten drei Läufe starten beim Boot und danach im Takt `RETENTION_SWEEP_INTERVAL_MS` über `starteAufbewahrung` (`src/zeitsteuerung.js`, Aufruf in `src/boot.js`). Mit `QUEUE_BACKEND=pgboss` ist der Takt ein pg-boss-Zeitplan (`plane` in `src/nummern/queue/adapters/pgboss/queue.ts`) und läuft bei mehreren Instanzen je Takt einmal; mit `memory` läuft er im Prozess.

Dieselbe Regel gilt für die Session-Aufbewahrung (`src/wiring/session-aufbewahrung.js`), den Löschtakt der Webhook-Ablage (`planeLoeschtakt` in `src/store/webhook-zustellung.js`) und die drei Sweeps des Web-Logins (`src/wiring/web-login.js`: contract-end, cancellation-mail, abgleich); Namen und Takte stehen dort. Ein pg-boss-Zeitplan kennt nur Takte in ganzen Minuten oder Stunden, die 24 h teilen (`cronFuerTakt` in `src/nummern/queue/adapters/pgboss/queue.ts`); ein anderer Takt lässt den Start scheitern.

Im Fristen-Takt (`starteFristenTakt` in `src/zeitsteuerung.js`) läuft zusätzlich `nachholen` aus `src/billing/abrechnung-nachholen.ts`: Anrufe, deren Abrechnung beim Anrufende gescheitert ist, werden nachgebucht, sobald ihr Ende gespeichert ist; bei leerer Liste tut der Lauf nichts. Nach einem Neustart holt der Nachbuchlauf (`src/billing/sprachminute-nachbuchen.ts`) sie.

Die Teilläufe des Sweep-Takts (`TEILLAEUFE` in `src/zeitsteuerung.js`, Aufruf `starteSweepTakt` in `src/boot.js`) sind je ein eigener Zeitplan im Takt `costTruingSweepIntervalMs` (`src/konfiguration/rohwerte-billing.ts`) und gelten nach derselben Regel; die Frist des Herzschlags steht in `src/nummern/queue/zeitplan-frist.ts`.

## Tabellen mit Frist und Aufräumlauf

| Tabelle oder Archiv | Frist und Lauf | Quelle |
| --- | --- | --- |
| `call`, Benachrichtigungen, Action Items (offen und erledigt) | `RETENTION_DAYS` | `src/config.ts` (`privacy.retentionDays`), `src/store/state-ops.js` |
| `settings`, `profile`, `calendar_event` und in `tenant` Name, private Nummer, Newsletter-Zustimmung und -Empfänger | `CONTRACT_END_RETENTION_DAYS` nach Vertragsende (`suspended_at`, Abo-Zustand `beendet`), Lauf `contract-end`; Zeitpunkt der Löschung in `tenant.kundendaten_geloescht_am` und im `audit_log`. Login (`account`), Verbrauch und Stripe-Bezug bleiben | `src/store/vertragsende-daten.ts`, `src/billing/contract-end-cleanup.ts` |
| `session` | `SESSION_AUFBEWAHRUNG_TAGE` nach Ungültigmachen, ohne Ungültigmachen nach Ablauf; Lauf beim Start und alle 6 Stunden | `src/wiring/session-aufbewahrung.js` |
| `cookie_consent_log` | `COOKIE_CONSENT_RETENTION_DAYS`, täglicher Lauf | `src/cookie-consent-log.js` |
| `leitungsplatz`, `budget_reservierung`, `konsult_platz`, `webhook_zustellung`, `login_bremse`, `instanz_lebenszeichen` | eigener Ablauf je Zeile, Löschen im jeweiligen Store | `src/store/leitungsplaetze-pg.js`, `src/store/budget-reserve-pg.js`, `src/store/konsult-plaetze-pg.js`, `src/store/webhook-zustellung.js`, `src/store/login-bremse.js`, `src/store/instanz-besitz.js` |
| `anruf_schluessel` | mit dem Anruf (`ON DELETE CASCADE`), nur Prüfsummen | `src/db/migrations/0019_anruf_schluessel.sql`, `src/db/migrations/0054_anruf_schluessel_suche.sql` |
| `zusammenfassung_uebersetzt` | mit dem Anruf (`ON DELETE CASCADE`), übersetzte Zusammenfassung je Sprache | `src/db/migrations/0045_zusammenfassung_uebersetzt.sql` |
| `anruf_kosten` | mit dem Anruf (`ON DELETE CASCADE`), nur Beträge, Minuten und Zeitpunkte | `src/db/migrations/0046_anruf_kosten.sql` |
| `anruf_ki_kosten`, `anruf_ki_offen` | mit dem Kunden (`ON DELETE CASCADE`), nur Modell, Tokens, Beträge und Grund | `src/db/migrations/0047_anruf_ki_kosten.sql` |
| `nummer_schluessel` | mit der Nummer (Trigger auf `number`), nur Prüfsumme und Mandant | `src/db/migrations/0030_nummer_schluessel.sql` |
| `vorspann_zustand` | Zeile je Vorspann-Anruf: gelöscht beim Auflegen, sonst nach `expires_at` im Sweep-Takt (alle Mandanten, Teillauf `vorspann-aufraeumen`) und beim nächsten Anlegen; enthält den Satz und das Token der TTS-Ablage | `src/store/vorspann-zustand.js`, `TEILLAEUFE` in `src/zeitsteuerung.js`, `src/db/migrations/0032_vorspann_zustand.sql`, Fristspalten `src/db/migrations/0033_vorspann_fristen.sql` |
| `nummer_lebend_zahl` | eine Zeile, Trigger auf `number`; nur die Anzahl lebender Nummern, keine Kennungen | `src/db/migrations/0034_nummer_lebend.sql` |
| `offener_auftrag_schluessel` | solange der Auftrag `queued` ist (Trigger auf `provisioning_job`); nur Auftrags-Id und Mandanten-Id | `src/db/migrations/0035_offener_auftrag_schluessel.sql` |
| Archiv der Warteschlange (pg-boss) | Aufbewahrung, Löschen nach Erledigung und Totpost-Aufbewahrung als Konstanten `RETENTION_SECONDS`, `DELETE_AFTER_SECONDS`, `DEAD_LETTER_RETENTION_SECONDS`; Pflege durch pg-boss | `src/nummern/queue/adapters/pgboss/queue.ts` |

## Bewusst unbegrenzt, Entscheidung offen

Diese Tabellen haben keinen Aufräumlauf. Geld- und Nachweisdaten werden nicht ohne ausdrückliche Entscheidung je Tabelle gelöscht (Issue #3373):

- `audit_log` (Compliance, `src/db/migrations/0001_ausgang.sql`)
- `usage_event`
- `call_cost_evidence`
- `cost_cross_check`
- `stripe_ereignis_register`

## Beim Anbieter ElevenLabs

Die Frist für Gespräche beim Sprachagenten steht je Umgebung in `platform_settings.privacy` von `elevenlabs/agent_configs/staging.json` und `produktion.json`. Die neue Datenschutzerklärung nennt 30 Tage; sie kommt mit der neuen Webseite und geht erst live, wenn die Produktion diese Frist hat.

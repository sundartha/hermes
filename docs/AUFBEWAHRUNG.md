# Aufbewahrung und Aufräumläufe

Jede Zeile nennt Tabelle oder Archiv, was gelöscht wird und wo Frist und Aufräumlauf stehen. Werte stehen nur an der genannten Quelle.

## Einstellungen mit dem Wert 0

| Einstellung | Bedeutung von `0` | Quelle |
| --- | --- | --- |
| `RETENTION_DAYS` | Aufbewahrung aus: nichts wird gelöscht, beendete Anrufe, Benachrichtigungen und Action Items bleiben unbegrenzt liegen. | `.env.example`, `src/anrufdaten/anrufe-loeschen-sql.ts` (`abgelaufenesAufraeumen`) |
| `EVIDENCE_RETENTION_DAYS` | Zitate aus früheren Ergebnissen werden beim nächsten Lauf entfernt, bei einem höheren Wert nach so vielen Tagen. Neue Zitate speichert Hermes nicht. | `.env.example`, `src/anrufdaten/anrufe-loeschen-sql.ts` (`abgelaufenesAufraeumen`) |

Die drei Läufe starten nur im Takt `RETENTION_SWEEP_INTERVAL_MS` über `starteAufbewahrung` (`src/zeitsteuerung.ts`, Aufruf in `src/boot.js`), nicht beim Boot. Mit `QUEUE_BACKEND=pgboss` ist der Takt ein pg-boss-Zeitplan (`plane` in `src/nummern/queue/adapters/pgboss/queue.ts`) und läuft bei mehreren Instanzen je Takt einmal; mit `memory` läuft er im Prozess.

Dieselbe Regel gilt für die Session-Aufbewahrung (`src/kundenkonto/session-aufbewahrung.ts`) und den Löschtakt der Webhook-Ablage (`planeLoeschtakt` in `src/betrieb/webhook-zustellung.ts`).

Die Sweeps des Web-Logins (`src/wiring/web-login.ts`: contract-end, abgleich, abgleich-nummern, stripe-offen, widerruf, kundenmail, kundenwunsch, cookie-protokoll, konto-loeschen) laufen im selben Zeitplan, aber nicht beim Boot; Namen und Takte stehen dort. Nur `stripe-offen` läuft auch beim Boot: Er nimmt Meldungen von Stripe auf, die ein ausgefallener Server nicht mehr verarbeitet hat.

Ein pg-boss-Zeitplan kennt nur Takte in ganzen Minuten oder Stunden, die 24 h teilen (`cronFuerTakt` in `src/nummern/queue/adapters/pgboss/queue.ts`); ein anderer Takt lässt den Start scheitern.

Im Fristen-Takt (`starteFristenTakt` in `src/zeitsteuerung.ts`) läuft zusätzlich `nachholen` aus `src/billing/abrechnung-nachholen.ts`: Anrufe, deren Abrechnung beim Anrufende gescheitert ist, werden nachgebucht, sobald ihr Ende gespeichert ist; bei leerer Liste tut der Lauf nichts. Nach einem Neustart holt der Nachbuchlauf (`src/billing/sprachminute-nachbuchen.ts`) sie.

Die Teilläufe des Sweep-Takts (`TEILLAEUFE` in `src/zeitsteuerung.ts`, Aufruf `starteSweepTakt` in `src/boot.js`) sind je ein eigener Zeitplan im Takt `costTruingSweepIntervalMs` (`src/konfiguration/rohwerte-billing.ts`) und gelten nach derselben Regel; die Frist des Herzschlags steht in `src/nummern/queue/zeitplan-frist.ts`.

## Tabellen mit Frist und Aufräumlauf

| Tabelle oder Archiv | Frist und Lauf | Quelle |
| --- | --- | --- |
| `call`, Benachrichtigungen, Action Items (offen und erledigt) | `RETENTION_DAYS` | `src/config.ts` (`privacy.retentionDays`), `src/anrufdaten/anrufe-loeschen-sql.ts` |
| `transcript_segment` | Mit dem Speichern der Zusammenfassung gelöscht. Eine Zusammenfassung gibt es nur nach einem Gespräch über ElevenLabs; bei allen anderen Anrufen wird das Transkript beim Abschluss gelöscht. Bei Anrufen mit geführtem Gespräch über ElevenLabs, ein- und ausgehend, auch abgebrochenen und gescheiterten, entsteht die Zusammenfassung erst, wenn das fertige Gespräch da ist: ElevenLabs schickt es, sonst liest Hermes es 60 Sekunden nach dem Auflegen und ein letztes Mal am Ende der Wartezeit; kommt es in der Wartezeit (`ERGEBNIS_WARTEZEIT_MS`, Vorgabe 10 Minuten) nicht, wird das Transkript ohne Zusammenfassung gelöscht. Eine gescheiterte Zusammenfassung holt der Fristen-Lauf nach, höchstens 3 Versuche je Anruf insgesamt; Abstand frühestens 5 und dann 30 Minuten. Spätestens 24 h nach Anrufende löscht es ein Lauf je Minute, ebenso Zeilen, die nach dem Löschen noch eintreffen; bleibt danach eines liegen, geht eine Meldung an Grafana | `src/anrufdaten/gespraechsverlauf-sql.ts` (`zusammenfassungSchreiben`, `faelligeTranskripteLoeschen`, `VERSUCHE_JE_ANRUF`), `src/elevenlabs/ergebnis-schritt.ts` (`ergebnisSchritt`), `src/zeitsteuerung.ts` (`starteTranskriptLauf`), `src/utils/betriebsmessung.ts` (`zaehleTranskriptUeberfaellig`) |
| Gespräch bei ElevenLabs (Transkript, außerhalb unserer Datenbank) | Produktion: Beim Sichern des fertigen Gesprächs speichert Hermes den Betrag und merkt das Löschen vor. Gibt es nichts auszuwerten (etwa nach einem Fehlersatz oder einem nicht angenommenen Anruf), geschieht beides, sobald ElevenLabs das fertige Gespräch meldet. Der Kostenlauf löscht es, sobald das Ergebnis feststeht, und wiederholt ein gescheitertes Löschen bis 72 Stunden nach Anrufende. Ohne gespeicherten Betrag merkt Hermes nichts vor, dann löscht es nur der Anbieter; zusätzlich gilt die Aufbewahrung beim Anbieter (`retention_days`). Staging: Hermes löscht nicht, die Gespräche bleiben für Tests nachlesbar. Den Unterschied macht allein `delete_transcript_and_pii` in der Agent-Datei. Gespräche von vor der Umstellung: auf Anfrage von Hand (#8558) | `elevenlabs/agent_configs/produktion.json`, `elevenlabs/agent_configs/staging.json` (`platform_settings.privacy`), `src/billing/gespraech-kosten.ts`, `src/billing/anrufkosten-lauf.ts` |
| `session` | `SESSION_AUFBEWAHRUNG_TAGE` nach Ungültigmachen, ohne Ungültigmachen nach Ablauf; Lauf alle 6 Stunden | `src/kundenkonto/session-aufbewahrung.ts` |
| `widerruf` | sechs Jahre nach Ende des Eingangsjahres (deutsche Zeit); Lauf `widerruf` des Web-Logins, der auch offene Mails nachsendet | `src/billing/widerruf-ablage.ts`, `src/wiring/web-login.ts` |
| `kundenmail` | sechs volle Kalenderjahre nach dem Jahr des Anlegens (deutsche Zeit); Lauf `kundenmail` des Web-Logins. Bleibt nach dem Löschen des Mandanten bestehen | `src/billing/kundenmail-ablage.ts`, `src/wiring/web-login.ts` |
| `kundenwunsch` (Wünsche von der Startseite und Feedback aus dem Chat, Spalte `herkunft`) | 12 Monate nach dem Eingang; täglicher Lauf `kundenwunsch` des Web-Logins, auf Wunsch vorher über die Betreiberseite `/app/wuensche`. Der Hinweis im Postfach enthält weder Text noch Adresse | `src/kundenkonto/kundenwunsch-ablage.ts`, `src/wiring/web-login.ts` |
| Mandant mit allen Tabellen am Mandanten (auch `usage_event`, `call_cost_evidence`), `profile` und die WorkOS-Anmeldung | 12 Kalendermonate ab `suspended_at` bei Abo-Zustand `beendet`; täglicher Lauf `konto-loeschen`. Eine Wiederzahlung leert `suspended_at` und setzt die Frist zurück. Es bleiben: Stripe-Kunde und Rechnungen, `audit_log`, `widerruf`, `kundenmail`, `platform_number_use`. Vor dem Ausrollen muss ein Mensch `WORKOS_MANAGEMENT_API_KEY` mit Löschrecht bei Render setzen, sonst löscht der Lauf nichts | `src/billing/konto-loeschen.ts`, `src/wiring/web-login.ts` |
| `cookie_consent_log` | `COOKIE_CONSENT_RETENTION_DAYS`; täglicher Lauf `cookie-protokoll` des Web-Logins | `src/kundenkonto/cookie-consent-log.ts`, `src/wiring/web-login.ts` |
| `leitungsplatz` | solange der Anruf läuft oder das Auflegen einer Leitung noch offen ist (Trigger auf `anruf_frist` und `leitung_auflegen`); ein wartender Anruf hat zusätzlich einen eigenen Ablauf | `src/db/migrations/20261226061635_leitungsplatz_bis_anrufende.sql`, `src/anrufe/leitungsplaetze-sql.ts` |
| `webhook_zustellung`, `login_bremse`, `instanz_lebenszeichen` | eigener Ablauf je Zeile, Löschen im jeweiligen Store | `src/betrieb/webhook-zustellung.ts`, `src/kundenkonto/login-bremse.ts`, `src/store/instanz-besitz.ts` |
| `stripe_kunde_abgleich` | 24 Stunden nach dem letzten Lesen, sobald keine Meldung mehr offen ist; Lauf `stripe-offen` des Web-Logins, jede Minute. Ein offener Kunde bleibt, bis der Abgleich gelingt. Eine Zeile je Stripe-Kunde: Kundennummer, Zeitpunkte, Zahl der Fehlversuche und Ergebnis des Abgleichs | `src/billing/stripe-abgleich-ablage.ts`, `src/billing/offene-kunden-lauf.ts` |
| `anrufstart_fehler` | eine Stunde nach der Meldung, gelöscht beim Eintreffen der nächsten; nur Prüfsumme der Gesprächskennung, Grund und Zeitpunkt | `src/anrufe/anrufstart-fehler-sql.ts` |
| `zusammenfassung_uebersetzt` | mit dem Anruf (`ON DELETE CASCADE`), übersetztes Ergebnis (Zusammenfassung, Antwort der Gegenseite, nächste Schritte) je Sprache | `src/db/migrations/0045_zusammenfassung_uebersetzt.sql`, `src/db/migrations/20261227183703_ergebnis_uebersetzt.sql` |
| `anruf_kosten` | mit dem Anruf (`ON DELETE CASCADE`), nur Beträge, Minuten und Zeitpunkte. Die Zeile entsteht mit dem fertigen Gespräch von ElevenLabs; ein nicht angenommener Anruf braucht keine | `src/db/migrations/0046_anruf_kosten.sql`, `src/billing/gespraech-kosten.ts` |
| `anruf_ki_kosten`, `anruf_ki_offen` | mit dem Kunden (`ON DELETE CASCADE`), nur Modell, Tokens, Beträge und Grund | `src/db/migrations/0047_anruf_ki_kosten.sql` |
| `anruf_suche_kosten` | mit dem Kunden (`ON DELETE CASCADE`), nur Beträge und Zeitpunkte | `src/db/migrations/20261224024638_anruf_suche_kosten.sql` |
| `anruf_telnyx_kosten` | mit dem Kunden (`ON DELETE CASCADE`), nur Kennung der Leitung, Beträge und Zeitpunkte | `src/db/migrations/20261228201533_anruf_telnyx_kosten.sql` |
| `minutenpaket` | mit dem Kunden (`ON DELETE CASCADE`), gekaufte Zusatzminuten: Kennung der Rechnung, Paket, Betrag, Zeitpunkte und der Wortlaut der Zustimmung. Die Rechnung selbst liegt bei Stripe | `src/billing/minutenpaket-ablage.ts`, `src/db/migrations/20261228232927_minutenpaket.sql` |
| `minutenpaket_rest` | mit dem Kunden (`ON DELETE CASCADE`), nur eine Minutenzahl je Abrechnungszeitraum: der unverbrauchte Rest gekaufter Minuten, der bei einem Tarifwechsel in den neuen Zeitraum mitgeht | `src/billing/minutenpaket-ablage.ts`, `src/db/migrations/20261229082803_minutenpaket_rest.sql` |
| `vorspann_zustand` | Zeile je Vorspann-Anruf: gelöscht beim Auflegen, sonst nach `expires_at` im Sweep-Takt (alle Mandanten, Teillauf `vorspann-aufraeumen`) und beim nächsten Anlegen; enthält den Satz und das Token der TTS-Ablage | `src/anrufe/vorspann-zustand-sql.ts`, `TEILLAEUFE` in `src/zeitsteuerung.ts`, `src/db/migrations/0032_vorspann_zustand.sql`, Fristspalten `src/db/migrations/0033_vorspann_fristen.sql` |
| `telnyx_preis`, `telnyx_preisliste` | keine Kundendaten: eine Fassung der Preisliste von Telnyx und ihr Stand. Hermes prüft nach dem Start und dann stündlich, ob die letzte erfolgreiche Prüfung mindestens 24 Stunden her ist. Nennt Telnyx dann eine neue Fassung, ersetzt sie die alte ganz | `src/billing/preisliste-ablage.ts`, `src/billing/preisliste-lauf.ts` |
| Archiv der Warteschlange (pg-boss) | Aufbewahrung, Löschen nach Erledigung und Totpost-Aufbewahrung als Konstanten `RETENTION_SECONDS`, `DELETE_AFTER_SECONDS`, `DEAD_LETTER_RETENTION_SECONDS`; Pflege durch pg-boss | `src/nummern/queue/adapters/pgboss/queue.ts` |

## Bewusst ohne Frist, entschieden

| Tabelle | Grund | Quelle |
| --- | --- | --- |
| `kundenkennzahl` | Nur Summen je Woche oder Monat, ohne Spalte für Kunden und ohne Kennung, Nummer oder Gesprächsinhalt. Ihr Zweck ist der Vergleich über Monate, die Anrufe dahinter sind nach `RETENTION_DAYS` gelöscht (Issue #10115) | `src/betrieb/kundenkennzahlen-sql.ts`, `src/db/migrations/20261229231601_kundenkennzahl.sql` |

## Bewusst unbegrenzt, Entscheidung offen

Diese Tabellen haben keinen Aufräumlauf. Geld- und Nachweisdaten werden nicht ohne ausdrückliche Entscheidung je Tabelle gelöscht (Issue #3373):

- `audit_log` (Compliance, `src/db/migrations/0001_ausgang.sql`)
- `stripe_ereignis_register`

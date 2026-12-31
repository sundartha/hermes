# Hermes

Hermes ist ein Telefon-KI-Agent als MCP-Server. Nutzer steuern ihn mit ihrem eigenen KI-Assistenten über MCP. Die Telefonie läuft über Telnyx, das Gespräch führt ein ElevenLabs-Sprachagent. Hermes ruft echte Menschen an, und jede Minute kostet echtes Geld.

## Befehle

- Installieren: `npm ci`
- Eine Testdatei: `npm test -- test/<bereich>/<name>.test.js`
- Lint: `npx eslint <geänderte Dateien>` (das ganze Repo prüft die CI)
- Typen: `npm run typecheck`
- Eine Prüfung der CI lokal: `node tools/pruefen.mjs <schritt>`
- Neue Datei: `npm run neu -- <route|fachdatei|test> <baustein oder bereich> <name>`
- Lokal starten: `PORT=3999 SKIP_TWILIO_SIGNATURE_CHECK=true OUTAGE_ALERT_WINDOW_MS=0 npm start`

## Wie Änderungen entstehen

Änderungen am Code baut das Bausystem (`sundartha/bausystem`) aus GitHub-Issues mit dem Label `archon`. Aus einem Chat oder Thread heraus entsteht dafür kein eigener Pull Request, sondern nach dem Ja des Auftraggebers ein Issue. Darin steht alles Nötige, denn das Bausystem kennt den Chat nicht. Das Repo ist öffentlich: Kundendaten, Zugangsdaten und offene Sicherheitslücken gehören nicht hinein. Die Gestaltung der Website (`apps/web`) läuft über einen eigenen Branch und Pull Request (`docs/RUNBOOK-LAB-LIVE.md`). Die Sitzungen des Bausystems selbst folgen ihrem Auftrag.

## Produktregeln

Diese Regeln schützen Angerufene, Kunden und Geld. Eine Änderung an ihnen entscheidet ein Mensch, kein Agent.

1. **Sperren vor jedem Anruf.** Jeder Weg, der einen Anruf auslöst, durchläuft dieselben Sperren: Freischaltung des Mandanten (Abo und KYC), globaler Stopp `OUTBOUND_FROZEN`, Sperrliste, Land, Stundenlimit, die Minutengrenze je Mandant und die Signaturprüfung der Anbieter-Webhooks. Die Minutengrenze gilt ein- und ausgehend und beendet auch ein laufendes Gespräch, nur der Betreiber-Mandant ist ausgenommen.
2. **Offenlegung.** Bei einem ausgehenden Anruf sagt der erste Satz, dass eine KI im Auftrag von jemandem anruft (`LOCALES.<lang>.disclosure`). Ruft Hermes die private Nummer an, die ein Mandant für sich hinterlegt hat, darf der Agent ihn stattdessen direkt ansprechen; dass eine KI spricht, sagt er auch dann. Diese Ausnahme gilt nur für die Nummer, die der Mandant durch einen Anruf an seine Hermes-Nummer bestätigt hat. Ob sie gilt, berechnet der Server (`src/anrufe/callee-is-owner.ts`), nie ein Parameter des Aufrufers oder das Sprachmodell. Nimmt dort jemand anderes ab, sagt der Agent sofort den vollen Satz.
3. **Anmeldung.** Jeder Endpunkt verlangt eine angemeldete Identität. Öffentliche Ausnahmen stehen mit Grund in `src/kundenkonto/route-policy.js`. Zugangsdaten und Geheimnisse werden timing-sicher verglichen (`safeEqual`).
4. **Geheimnisse** liegen nur in `.env` oder im Render-Dashboard, nie im Repo, in Logs, Antworten oder MCP-Ausgaben.
5. **Audio** läuft nie durch MCP, nur Transkripte und Status.

## Tests

Die sieben Regeln gelten für neue und für bestehende Tests.

1. **Gewolltes Verhalten.** Der Name sagt als Satz, was ein Kunde, ein Betreiber oder ein anderes System erlebt. Die erwarteten Werte kommen aus der Anforderung, nie aus der Ausgabe des Codes.
2. **So klein wie möglich, und nur einmal.** Entscheidet der Code etwas (Betrag, Grenze, Text, Zustand), ist der Test eine Tabelle aus Eingabe und Ergebnis an der Funktion. Datenbank, Server oder Browser laufen nur mit, wenn das Verhalten erst dort entsteht, und dann einmal je Weg.
3. **Ergebnis statt Weg.** Geprüft wird, was herauskommt, nicht wie: keine Abfragetexte, keine inneren Aufrufe, kein innerer Speicher, keine Protokollzeilen. Nach einem reinen Umbau bleibt der Test unverändert grün.
4. **Eigenes echt, Fremdes nachgebaut.** Eigener Code und Datenbank laufen echt. Nur fremde Dienste wie Telnyx, ElevenLabs und Stripe werden ersetzt, durch einen gemeinsamen Nachbau, der echten Antworten entspricht.
5. **Immer dasselbe Ergebnis.** Zeit vergeht nur über die Testuhr. Gewartet wird auf genau das Ereignis, das der Test prüft. Kein Test hängt von einem anderen ab.
6. **Er wird rot, wenn es kaputt ist.** Das hat jemand gesehen, vor dem Bau oder mit einem absichtlich eingebauten Fehler. Auch die Fehlerwege haben Tests: Ausfall, Zeitüberschreitung, doppelte Zustellung.
7. **Auf einen Blick verständlich.** Ein Verhalten je Test, Werte ausgeschrieben, keine Verzweigung. Die Meldung nennt erwarteten und tatsächlichen Wert, nicht nur eine abgelaufene Zeitgrenze.

Erfundene Schlüssel kommen aus `test/gemeinsam/erfundene-geheimnisse.js`.

## Fallen

- `SKIP_TWILIO_SIGNATURE_CHECK` schaltet trotz des Namens die Prüfung aller `/voice`-Webhooks ab, nicht nur für Twilio.
- `ALLOWED_NUMBERS` liest der Code nicht mehr.
- Eine neue Umgebungsvariable gehört in `src/config.ts` und `.env.example`, in `render.yaml` nur, wenn bei Render ein Wert gesetzt wird. Der Standardwert steht nur im Code.
- Vor Arbeit an der Website `docs/RUNBOOK-LAB-LIVE.md` lesen.
- Eine neue Migration heißt `src/db/migrations/$(date -u +%Y%m%d%H%M%S)_<name>.sql`. Hermes liest den Ordner, keine Liste. Hängt sie von einer später gemergten ab, bekommt sie einen neuen Zeitpunkt.

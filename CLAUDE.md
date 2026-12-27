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

## Produktregeln

Diese Regeln schützen Angerufene, Kunden und Geld. Eine Änderung an ihnen entscheidet ein Mensch, kein Agent.

1. **Sperren vor jedem Anruf.** Jeder Weg, der einen Anruf auslöst, durchläuft dieselben Sperren: Freischaltung des Mandanten (Abo und KYC), globaler Stopp `OUTBOUND_FROZEN`, Sperrliste, Land, Stundenlimit, die Minutengrenze je Mandant und die Signaturprüfung der Anbieter-Webhooks. Die Minutengrenze gilt ein- und ausgehend und beendet auch ein laufendes Gespräch, nur der Betreiber-Mandant ist ausgenommen.
2. **Offenlegung.** Bei einem ausgehenden Anruf sagt der erste Satz, dass eine KI im Auftrag von jemandem anruft (`LOCALES.<lang>.disclosure`). Ruft Hermes die private Nummer an, die ein Mandant für sich hinterlegt hat, darf der Agent ihn stattdessen direkt ansprechen; dass eine KI spricht, sagt er auch dann. Diese Ausnahme gilt nur, wenn `OWNER_SELF_CALL_ENABLED` an ist und der Mandant in `OWNER_SELF_CALL_TENANT_IDS` steht, weil niemand prüft, ob die hinterlegte Nummer dem Mandanten gehört. Ob sie gilt, berechnet der Server (`src/anrufe/callee-is-owner.ts`), nie ein Parameter des Aufrufers oder das Sprachmodell. Nimmt dort jemand anderes ab, sagt der Agent sofort den vollen Satz.
3. **Anmeldung.** Jeder Endpunkt verlangt eine angemeldete Identität. Öffentliche Ausnahmen stehen mit Grund in `src/kundenkonto/route-policy.js`. Zugangsdaten und Geheimnisse werden timing-sicher verglichen (`safeEqual`).
4. **Geheimnisse** liegen nur in `.env` oder im Render-Dashboard, nie im Repo, in Logs, Antworten oder MCP-Ausgaben.
5. **Audio** läuft nie durch MCP, nur Transkripte und Status.

## Tests

Ein Test wird rot, wenn sich für einen Kunden oder Angerufenen etwas falsch verhält, und bleibt grün, wenn nur Code umgebaut oder Text umformuliert wird. Deshalb testen wir über den echten Eingang (MCP-Werkzeug, HTTP-Route, Anbieter-Webhook) oder reine Fachlogik als Tabelle von Eingabe und Ergebnis. Erfundene Schlüssel kommen aus `test/gemeinsam/erfundene-geheimnisse.js`.

## Fallen

- `SKIP_TWILIO_SIGNATURE_CHECK` schaltet trotz des Namens die Prüfung aller `/voice`-Webhooks ab, nicht nur für Twilio.
- `ALLOWED_NUMBERS` liest der Code nicht mehr.
- Eine neue Umgebungsvariable gehört in `src/config.ts` und `.env.example`, in `render.yaml` nur, wenn bei Render ein Wert gesetzt wird. Der Standardwert steht nur im Code.
- Vor Arbeit an der Website `docs/RUNBOOK-LAB-LIVE.md` lesen.
- Eine neue Migration heißt `src/db/migrations/$(date -u +%Y%m%d%H%M%S)_<name>.sql`. Hermes liest den Ordner, keine Liste. Hängt sie von einer später gemergten ab, bekommt sie einen neuen Zeitpunkt.

# Onboarding für Mitarbeiter

Willkommen beim **Hermes** – ein autonomer Telefon-Assistent (Telnyx + Claude) mit MCP-Anbindung an Claude. Lies zuerst die `README.md` (Architektur, Demo-Drehbuch), dann hier weiter.

## Was läuft wo

| Komponente               | Ort                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| Produktion (24/7)        | https://vodafone-agent.onrender.com – Deploy nur per Handstart in Render                 |
| Dashboard                | https://vodafone-agent.onrender.com (User `admin`, Passwort bekommst du von Jonas)       |
| MCP-Connector für Claude | `https://vodafone-agent.onrender.com/mcp` (Settings → Connectors → Add custom connector) |
| Hosting                  | Render.com, Plan `0.5c-512mb`, Region Frankfurt, Service `Hermes` (Account: Jonas)       |
| Telefonie                | Telnyx, TeXML-Application hält die Voice-URL (Account: Jonas)                            |

## Lokal entwickeln

```bash
git clone https://github.com/sundartha/hermes.git
cd hermes
npm install
cp .env.example .env   # Werte bekommst du PRIVAT von Jonas (Signal/persönlich - NIE per Git/Issue/Chat-Tool)
npm start              # http://localhost:3000
npm run check          # prüft Keys, Owner-Nummer, Tunnel
```

Für lokale Telefonie-Tests brauchst du einen eigenen Tunnel (ngrok) ODER du testest gegen die Render-Instanz. `node scripts/set-public-url.js <url>` setzt nur `PUBLIC_URL` in der `.env`; die **TeXML-Voice-URL** biegst du im Telnyx-Portal von Hand auf deine Tunnel-URL um. Achtung: es gibt nur EINE TeXML-Application – wer sie umbiegt, klaut die Produktion. Danach zurückstellen auf `https://vodafone-agent.onrender.com/voice/incoming`.

## Regeln (wichtig)

1. **Niemals Secrets committen.** `.env`, `data/` sind gitignored – so lassen. Keine Keys in Code, Logs oder Markdown. Vor jedem Commit: `git diff --staged` auf Keys prüfen.
2. **Outbound-Freigabe**: per-Tenant-Verifikation (aktives Abo + KYC). Globaler Not-Aus: `OUTBOUND_FROZEN`.
3. **Budget-Guard**: Kunden sind durch ihre Restminuten begrenzt. Modell ist Haiku – bitte nicht ohne Absprache auf teurere Modelle wechseln.
4. `git push` liefert die Produktion nicht aus: Sie bekommt einen Commit nur per Handstart im Render-Dashboard (`docs/RUNBOOK-LAB-LIVE.md`, Abschnitt „Ablauf“).

## Code-Landkarte

```
src/server.js      Gateway: Provider-Webhooks, REST-API, MCP über HTTP (/mcp), Auth, Dashboard-Hosting
src/elevenlabs/claude.js  Zusammenfassung nach dem Anruf
src/mcp/mcp-tools.js   MCP-Tool-Definitionen (place_call, get_call_status, get_call_result, ...)
src/mcp-server.js  MCP stdio-Variante für Claude Desktop
src/store.js       JSON-Persistenz (auf Render ephemer - reset bei jedem Deploy)
src/config.ts      Konfiguration aus Env-Vars
public/tenant.html Dashboard (Navy-Design, Polling auf /api/state)
scripts/           check-setup.js (npm run check), set-public-url.js
```

## Sinnvolle nächste Aufgaben

- Persistenz: `store.js` auf eine echte DB heben (z. B. Render Postgres free / Supabase free)
- Google/Outlook-Kalender statt lokalem Demo-Kalender
- OAuth 2.1 für /mcp: Code steht (`MCP_AUTH=oauth`, Resource Server). Offen ist
  nur noch der Betreiber-Teil — IdP-Account (WorkOS) + scharf schalten. Einstellungen:
  `MCP_AUTH` und `OAUTH_ISSUER_URL`, erklärt im Abschnitt „MCP ueber HTTP“ der `.env.example`.
  Bis dahin schützt `/mcp` die fail-closed-Default (localhost) bzw. `MCP_AUTH_TOKEN`.

Hinweis (Testbau 2026-11-18): Diese Zeile wurde von einer Server-Kette gebaut und belegt, dass der Bauweg auch dort läuft.

# Hermes — autonomer Telefon-Assistent (MCP + echte Telefonie)

Ein echtes, funktionierendes Produkt (keine Simulation): Der Agent hat eine **eigene Rufnummer**, telefoniert **raus** („Ruf beim Friseur an und mach einen Termin") und nimmt **eingehende Anrufe** an (z. B. per Rufumleitung vom Handy). Gesteuert wird er aus **Claude heraus über MCP** — als Custom Connector (HTTP) oder via Claude Desktop (stdio). Nach jedem Gespräch: **Summary + Action Items**, auf Wunsch per SMS.

## Architektur

```
Claude (Chat) ──MCP Streamable HTTP (ngrok)──► /mcp ─┐
Claude Desktop ──MCP stdio──► src/mcp-server.js ─────┤   Gateway (dieser Node-Prozess)
Dashboard (Browser) ──REST──► /api/* ────────────────┘        │
                                                              │ Telnyx REST: Call Control
                                                              ▼
Angerufenes Handy ◄──Mobilfunknetz──► Telnyx ◄──── Budget-Engine: <Gather>/<Say> (STT/TTS de-DE)
                                                         └► Claude Haiku = Gehirn + Tools
```

**Budget-Engine** (die OpenAI-Realtime-Engine ist seit IE6-S2 entfernt):

|                    | `VOICE_ENGINE=budget` (Default)      |
| ------------------ | ------------------------------------ |
| Sprachverarbeitung | Telnyx TeXML STT/TTS (Azure-Stimmen, de-DE) |
| Gesprächsgefühl    | Walkie-Talkie-Takt, 1–3 s Latenz     |
| Kosten pro Call    | ~0,5–2 Cent Claude + Telnyx-Guthaben |
| Voraussetzungen    | nur Claude-Key                       |

Audio läuft **niemals durch MCP**. Call-Records liegen in Postgres (`DATABASE_URL` ist Pflicht).

## C-Telnyx — AI-Assistant-Engine (Barge-in, optional)

Dritte Voice-Variante (PLAN-TELNYX-AI-ASSISTANT.md): der Telnyx AI Assistant fuehrt die
Turns voll-duplex (STT/VAD/TTS/Barge-in) und ruft pro Turn unseren in-house Custom-LLM-Shim
(`/v1/chat/completions`); Claude-Brain, Ela-Stimme, Offenlegungssatz und die komplette
Safety-Gate-Kette bleiben in-house. Geschaltet ueber `TELNYX_AI_ASSISTANT_ENABLED`
(Default AUS -> Budget-Engine byte-identisch, Shim antwortet 404). Der Assistant wird
reproduzierbar via `scripts/telnyx-assistant-provision.mjs` angelegt (Runbook:
`docs/RUNBOOK-TELNYX-ASSISTANT.md`); der Live-Cutover ist Owner-gated (Flag im Dashboard
NACH verifiziertem Deploy, Rollback = Flag aus).

## Sicherheits-Gates (fest eingebaut)

- **Outbound-Freigabe:** per-Tenant-Verifikation (aktives Abo + KYC). Globaler Not-Aus: `OUTBOUND_FROZEN`.
- **Max-Dauer:** `MAX_CALL_DURATION_S` (Default 180 s, Max 300) beendet jeden Call hart (Provider-Zeitlimit + Timer).
- **Disclosure-Pflicht:** Der KI-Hinweis bei Outbound ist fest verdrahtet (Wortlaut: `src/i18n/locales.ts`, Schlüssel `disclosure` je Sprache; der Eröffnungssatz an Dritte: `src/i18n/eroeffnung.ts`). Auf dem ElevenLabs-Weg steht er im selben ersten Redebeitrag nach Gruß und Anlass, vor jeder Antwort des Gegenübers; der Anruf bricht ab, wenn er fehlt (`src/elevenlabs/convai.ts`). Auf dem `/voice`-Weg steht er weiter zuerst.
- **Budget-Guard:** die **pro-Tenant-Kostendecke** (`DEFAULT_TENANT_BUDGET_CENTS` bzw. die aus dem Plan abgeleitete `tenant_budget`-Zeile) stoppt neue Calls, Verbrauch live im Dashboard. `MAX_BUDGET_EUR` ist seit KS-P9/E10 **kein Gate mehr**, sondern Plattform-Beobachtung mit Schwellenwarnung (`PLATFORM_SPEND_WARN_PERCENT`).
- **Permissions:** Kalender / Buchen / persönliche Daten / Bankdaten pro Toggle im Dashboard — wirkt sofort auf die Tools des Agenten.

## Kosten

| Posten                     | Kosten                                                       |
| -------------------------- | ------------------------------------------------------------ |
| Telefonie (Telnyx)         | Prepaid-Guthaben: DID-Miete + Minutenpreis                   |
| Budget-Engine komplett     | ~0,5–2 Cent Claude pro Call → 10 € ≈ **hunderte Demo-Calls** |
| ngrok                      | gratis                                                       |

## Setup (~20 Minuten)

### 1. Telnyx-Konto + DID

1. Telnyx-Mission-Control-Portal: Konto anlegen, Guthaben aufladen, eine DID kaufen.
2. **API-Key** (`TELNYX_API_KEY`) und **Ed25519-Public-Key** des Accounts (`TELNYX_PUBLIC_KEY`, Webhook-Signaturprüfung — fail-closed) anlegen bzw. kopieren.
3. **TeXML-Application** anlegen (Voice → TeXML): `voice_url = <PUBLIC_URL>/voice/incoming` (POST). Ihre ID ist `TELNYX_CONNECTION_ID`; die gekaufte Nummer auf diese App routen.
4. **Account-ID** von der Portal-Startseite als `TELNYX_ACCOUNT_SID` eintragen (Pflicht für den Hangup).

Alle vier Werte sind in `.env.example` dokumentiert.

### 2. Projekt starten

```bash
cd vodafone-agent
npm install
cp .env.example .env    # ausfüllen: Keys, Nummern, ALLOWED_NUMBERS!
npm start               # Gateway + Dashboard auf http://localhost:3000
```

### 3. ngrok (gratis)

```bash
ngrok http 3000
```

Angezeigte URL als `PUBLIC_URL` in `.env` eintragen, Server neu starten. (Free-URLs wechseln bei jedem ngrok-Start → dann `PUBLIC_URL` **und** den Connector in Claude aktualisieren.)

### 3b. Setup pruefen (empfohlen, vor jeder Demo)

```bash
npm run check
```

Prüft automatisch: Anthropic-Key gültig + Modell verfügbar, aktive Owner-Nummer im Store, `PUBLIC_URL` gesetzt, Land-Gate/Stundenlimit plausibel, MCP-Auth-Modus, ngrok-Tunnel zeigt auf dieses Gateway, MCP-OAuth (bei `MCP_AUTH=oauth`). Erst demoen, wenn alles grün ist.

### 3c. Tests

```bash
npm test          # Regressionsschutz, muss gruen sein
npm run test:gates # i18n-Launch-Testkatalog, darf rot sein (sinkt Richtung 0 bis zum weltweiten Start)
```

Beide Laeufe partitionieren dieselbe Suite automatisch nach Katalog-ID im Testnamen (kein manuell gepflegter Ausschluss) — Details in `CLAUDE.md` unter "Befehle".

### 3d. Einrichtung für den Arbeitsweg

Der Arbeitsweg steht in `CLAUDE.md` (Abschnitt „Arbeitsweg“). Einrichtung:

1. Node 22 (Fassung aus `engines` in `package.json`), dann `npm ci`.
2. `git fetch` auf das Remote von `sundartha/hermes`: `npm run pruefen` vergleicht mit dessen `master` und fährt nur den schnellen Teilsatz (Lint, Bestände, Typen, Architektur, Bedrohungskatalog, Testschutz, die im Zweig geänderten Testdateien mit 2 Prozessen); alle übrigen Tests, Semgrep und Mutation laufen nur in der CI.
3. Postgres in der Hauptversion aus `tools/basis/squawk.toml` starten und `HERMES_TEST_POSTGRES_URL=postgres://<nutzer>:<port>/postgres` setzen.
4. Optional semgrep 1.177.0 in den `PATH` bringen, um `node tools/pruefen.mjs semgrep` einzeln zu fahren; sonst prüft nur die CI es.
5. `gh auth login`.

### 4. Provider-Webhooks setzen

Telnyx-Portal → Voice → **TeXML Application** (die aus Schritt 1):

- **Voice URL** → `POST` → `https://<ngrok>/voice/incoming`
- **Status Callback** → `POST` → `https://<ngrok>/voice/status`

Die URL hängt an der TeXML-Application, **nicht** an der einzelnen Nummer.

### 5. MCP mit Claude verbinden — Variante A: Custom Connector (empfohlen)

claude.ai oder Claude Desktop → **Settings → Connectors → Add custom connector**:

- URL: `https://<ngrok>/mcp`
- **`MCP_AUTH=oauth`** (empfohlen fürs Hosting): Beim Hinzufügen erscheint das
  Login-Fenster des IdP — anmelden, danach sind die Tools sichtbar. Einrichtung:
  `PLAN-SECURITY.md` (Phase 1, OAuth).
- **`MCP_AUTH_TOKEN`** (Legacy): taugt nur für curl-Tests — claude.ai kann kein
  statisches Bearer-Token senden. Ohne Token/OAuth ist `/mcp` nur von localhost erreichbar.

Danach sind die Tools im Chat sichtbar. Prompt-Beispiel:

> „Ruf +49172… an und vereinbare einen Testtermin für Samstag vormittag. Halte mich über den Fortschritt auf dem Laufenden."

Claude ruft `place_call` auf, pollt `get_call_status` (~alle 10 s) und holt bei `completed` das Ergebnis mit `get_call_result`.

### Variante B: Claude Desktop (stdio)

```json
{
  "mcpServers": {
    "vodafone-agent": {
      "command": "node",
      "args": ["/ABSOLUTER/PFAD/zu/vodafone-agent/src/mcp-server.js"]
    }
  }
}
```

### 6. Rufumleitung vom eigenen Handy (Inbound-Use-Case)

Umleitung „bei Nichtannahme" auf die Agent-Nummer: `**61*<AGENT-NUMMER>#` anrufen (aus: `##61#`).
Du gehst nicht ran → Agent übernimmt → du bekommst SMS mit Summary + Action Items.

## MCP-Tools (Verträge)

| Tool              | Parameter                                                                                                                                                        | Rückgabe                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `place_call`      | `to` (E.164; serverseitige Safety-Gates), `objective` (Pflicht), `opening_sentence` (Pflicht; Begrüßungssatz, höchstens 200 Zeichen, kein `?`), `briefing?`, `constraints?`, `language?` (Default de), `caller_name?` | `{call_id, status:"dialing"}`                                                                                                                                      |
| `get_call_status` | `call_id`, `language`                                                                                                                                            | `{status: dialing\|in_progress\|completed\|failed\|cancelled, duration_s, last_transcript_lines[]}`                                                                |
| `get_call_result`  | `call_id`, `language`                                                                                                                                            | `{result_summary, objective_achieved: true\|false\|unclear}` (Roh-Transkript wird nach der Summary geloescht, `transcript[]` daher leer fuer abgeschlossene Calls) |
| `cancel_call`     | `call_id`                                                                                                                                                        | `{status:"cancelled"}`                                                                                                                                             |
| `get_agent_number`   | `language`                                                                                                                                                       | `{number}`                                                                                                                                                         |

Bonus-Tools für die Hermes-Demo: `list_calls`, `list_action_items`, `get_agent_status`. `list_calls` und `get_agent_status` verlangen wie die übrigen Lese-Werkzeuge der Tabelle `language`, die Sprache der Anzeige (Quelle: `src/mcp/schemata.ts#anzeigeSpracheField`).

## Demo-Drehbuch (5 Minuten)

1. **Dashboard** (localhost:3000): Agent-Nummer + Live-Status, Permission-Toggles, Budget-Anzeige.
2. **Outbound aus Claude:** Custom Connector zeigen, dann „Ruf +49… an und vereinbare einen Testtermin Samstag vormittag." → Handy klingelt in ~15 s, Disclosure-Satz, Agent verhandelt. Im Dashboard läuft das Live-Transkript.
3. Claude pollt den Status im Chat und präsentiert am Ende die Zusammenfassung + Ergebnis (Roh-Transkript wird aus Datenschutzgründen nicht aufbewahrt).
4. **Inbound:** Kollege ruft deine Handynummer an, du gehst nicht ran → Umleitung → Agent bucht den Termin gegen deinen Kalender. Danach: **SMS mit Summary + Action Items**.
5. **Permissions live:** Kalender-Toggle aus → gleicher Anruf → Agent nimmt nur noch eine Nachricht auf.

## Deploy-Realität (Repo-Split) — ZUERST LESEN

**Der Live-Dienst Hermes deployt `https://github.com/sundartha/hermes`, Zweig `master`. Auto-Deploy ist aus: Antonio deployt von Hand.**

- Ein Merge nach `master` macht **NICHTS** live, bis Antonio den Deploy auslöst.
- Live-Stand verifizieren: im Render-Log das `[boot]`-Banner gegen den erwarteten Commit prüfen.

## Bekannte Stolpersteine

- **ngrok Free:** URL wechselt bei jedem Start → `PUBLIC_URL` + Connector-Eintrag aktualisieren.
- **Latenz:** Budget-Engine bleibt Turn-basiert (1–3 s).
- **Frische Demo:** eine frische, leere Datenbank (neue `DATABASE_URL`) setzt Calls/Items/Budgetzähler zurück.

## Typabdeckung

Die CI misst mit `npm run typecheck:abdeckung` den Anteil der Ausdrücke mit bekanntem Typ (type-coverage) und bricht, wenn er unter der Untergrenze `typeCoverage.atLeast` in `package.json` liegt. Der Wert steigt nur; die CI lehnt eine Senkung gegenüber der Basis ab.

## Bewusste Prototyp-Abweichungen (vs. Produkt-PRD)

- MCP-Auth: drei Modi über `MCP_AUTH` — Legacy/statisches Bearer-Token (`MCP_AUTH_TOKEN`, leer = `/mcp` nur von localhost), oder `oauth` (OAuth 2.1 Resource Server für den claude.ai-Login-Flow). Setup/Rollout siehe `PLAN-SECURITY.md`.
- Modernes JavaScript (ESM) und schrittweise TypeScript ohne Build-Step: Node führt `.ts` per Type-Stripping direkt aus, `npm run typecheck` prüft die Typen.
- Kalender = lokaler Speicher mit Beispielterminen statt Google/Outlook.
- Keine Nummern-Provisionierung, kein Multi-User, kein Billing, keine CAMARA-Anbindung, keine Datenbank.
- Spracherkennung (Budget-Engine, `<Gather input="speech">`): Telnyx nutzt `transcriptionEngine="Deepgram"` + `model="deepgram/nova-3"` (neutral gewählt über `STT_PROFILE`, im Telnyx-Renderer übersetzt). Telnyx transkribiert **ohne** `transcriptionEngine` gar nicht (das Weglassen war der Inbound-Audio-Bug: Agent hörte den Angerufenen nie). **Restrisiko:** die de-DE-Reife der Telnyx-in-house-Engine ist live noch unbestätigt; falls Deutsch schlecht erkannt wird, ist `transcriptionEngine="Google"` (akzeptiert `de-DE`) der Fallback — 1-Zeilen-Änderung im Telnyx-Renderer.
- Datenminimierung (DSGVO): Roh-Transkripte werden nach erfolgreicher Zusammenfassung gelöscht — nur Summary + Action Items bleiben gespeichert. `get_call_result` liefert für abgeschlossene Calls kein Volltranskript mehr. Datenresidenz EU (`render.yaml` `region: frankfurt`; Region ist per Blueprint nur für frische Deploys setzbar).
- Consult-Kanal am Call (`CONSULT_ENABLED`, Default aus): Rückfragen während der Klingelzeit laufen als **Stufe 0** über einen kurzen, vom Client gezogenen Long-Poll (`GET /api/calls/:id/consult`) — der MCP-Rückkanal (Sampling/Elicitation/MRTR/Tasks) ist in claude.ai und ChatGPT unbrauchbar. Stufe 1 (Tasks-Extension) bzw. Stufe 2 (MRTR) tauschen später **nur** `src/consult/delivery.ts`; Vertrag (`src/consult/ports.js`), Zustand (`call.consults`) und Aufrufer bleiben unberührt.
- Nachschlagen **im** Gespräch (`LOOKUP_ENABLED`, Default aus): das Werkzeug `look_up` schickt eine kurze Sachfrage an **Exa** — ein **neues Secret** (`EXA_API_KEY`) und ein **zweiter Auftragsverarbeiter**. Das durchbricht bewusst die Randbedingung im Kopf von `src/precall-briefing.js` („kein eigener Such-Client, kein zweites Secret"), die für die Vorab-Recherche (AL-P10, Anthropics serverseitiges `web_search`) weiter gilt. **Was rausgeht:** ausschließlich die vom Server gefilterte Sachfrage (`src/research/lookup-guard.ts`). **Was nicht rausgeht:** die Rufnummer des Angerufenen, E-Mail-Adressen, Ziffernfolgen ab 5 Stellen und wörtliche Übernahmen aus dem Transkript. Ein Namens-Filter existiert bewusst NICHT (`call.callerName` ist seit der Identitäts-Bindung G1 hart `null`, ein Filter darauf wäre toter Code mit einer falschen Schutzbehauptung) — das Verbot, Personenbezogenes des Gegenübers nachzuschlagen, trägt hier die Tool-Description. Wirksam nur als Schnittmenge mit `ASSISTANT_CONTEXT_ENABLED`, dem Per-Tenant-Recht `allowLookup`, Outbound-Richtung, einem gesetzten Key und der Budget-Engine; Treffer landen ausschließlich als `context.key_facts` im HINTERGRUND-Block. Details und die ehrliche Grenze des Filters: `PLAN-SECURITY.md`.
- DSGVO-Betroffenenrechte (Owner-Tenant): Auskunft/Export (Art. 15/20) als read-only `GET /api/tenant-data/export` (nur fuer den lokalen In-Process-Aufrufer, `internalOnly`; Calls ohne `streamToken`); Recht auf Löschung (Art. 17) als eigenständiges Script `node scripts/erase-tenant.js <tenantId> --confirm` (irreversibel, fail-closed, bewusst kein Netz-Endpunkt). Beide treffen call-verknüpfte Daten (Calls inkl. Transkripte, Action Items, call-verknüpfte Notifications); Einstellungen/Profile/Nummer/Kalender/Budget-Zähler bleiben erhalten.
- **Outbound-Absender ueber ElevenLabs: je Tenant-DID eine eigene Registrierung, kein gemeinsamer Rueckfall.** Der Anruf waehlt ueber Telnyx von der eigenen Nummer des Mandanten; die bei ElevenLabs registrierte SIP-Nummer (`POST /v1/convai/phone-numbers`) verbindet diese Nummer mit dem Agenten. Jede aktive Tenant-DID bekommt beim Kauf (nur mit `PROVISIONING_ENABLED`, Quelle `src/elevenlabs/nummern-registrierung.ts`) ihre eigene Registrierung ohne Ausgangs-Trunk; der Anrufstart legt keine an. Es gibt keine globale Registrierung und keine Konfiguration dafuer: fehlt die Registrierung der Nummer des Mandanten, bricht der Anruf **vor** dem Anbieteraufruf ab (Log `[el-outbound-weg] weg=abbruch grund=keine_eigene_registrierung`, Anruf `failed`, keine Kosten): lieber ein klarer Fehler als ein stiller Anruf ohne Absender. Reparaturlauf: `npm run elevenlabs:nummern`; er meldet jede Registrierung beim Anbieter, die zu keiner aktiven Nummer gehoert, als Waise. Details: `PLAN-SECURITY.md` Abschnitt "OUTBOUND-E5", `docs/RUNBOOK-OUTBOUND.md`.
- **Nutzungsbasierte Weiterbelastung: gebaut, bewusst inaktiv.** Der Verbrauchs-Ledger (`usage_event`) und der Melde-Pfad an Stripe (`POST /api/billing/flush-meters`, `flushMeters`, das Feld `stripe_meter_sent`) existieren vollständig — **sie laufen aber nicht.** Es gibt **keine** nutzungsbasierte Weiterbelastung an den Kunden: der Abo-Preis ist endgültig, das Kontingent ist in Minuten definiert, und ein Überzug wird nicht nachberechnet (Owner-Entscheidung vom 2026-08-03). Der Endpunkt hat deshalb bewusst **keinen Auslöser** — kein Cron, kein Sweep-Hook, kein Timer — und wird ausschließlich manuell von einem Betreiber-Konto aufgerufen. Er ist zusätzlich durch einen Stichtag verriegelt: `BILLING_FLUSH_EPOCH` (ISO-8601 mit Zone) ist der älteste Zeitpunkt, der überhaupt gemeldet werden darf; ist die Variable **nicht gesetzt — der ausgelieferte Zustand —, wird nichts gemeldet.** Die Fail-Richtung ist „meldet nichts", niemals „meldet alles". Grund: im Ledger stehen Zeilen aus dem Vorbetrieb (u. a. Inbound-Minuten zu einem alten Worst-Case-Tarif und zwei als Monatsmiete etikettierte Einrichtungsgebühren), ohne Riegel würde ein einziger Aufruf sie alle auf einmal an echte Kunden melden. Der Ledger selbst bleibt vollständig bestehen — er ist unsere **eigene Kostenrechnung und Belegkette**, nicht nur eine Rechnungsgrundlage. Ein Mechanismus, der so aussieht, als liefe er, ist gefährlicher als keiner; deshalb steht das hier und nicht nur im Code.

## Dateien

```
src/server.js      Gateway: Provider-Webhooks, REST-API, MCP ueber HTTP (/mcp), Dashboard-Hosting
src/claude.js      Gespraechslogik Budget-Engine + System-Prompts, Tools, Disclosure, Summary
src/mcp-tools.js   MCP-Tool-Definitionen (gemeinsam fuer HTTP- und stdio-Transport)
src/mcp-server.js  MCP stdio-Einstieg fuer Claude Desktop
src/store.js       JSON-Persistenz: Calls, Transkripte, Action Items, Kalender, Budget
src/config.ts      .env-Konfiguration + Validierung
scripts/check-setup.js  Setup-Checker: npm run check
```

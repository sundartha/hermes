# Ersatz-Server für den Lasttest

Ein Server spielt Telnyx, ElevenLabs, Anthropic, WorkOS (samt OAuth-Aussteller für MCP), Stripe und Exa nach, damit Hermes im Lasttest ohne echte Anrufe, SMS oder Zahlungen läuft.

**Warnung:** Der Ersatz gehört nur in eine Umgebung ohne echte Kunden und ohne echte Anbieter-Schlüssel. Sein OAuth-Aussteller gibt jedem, der eine E-Mail nennt, ein Token.

## Start

```
npm run ersatz
```

Als Render-Dienst: Größe Starter, Startbefehl `npm run ersatz`.

## Werte der Gruppe `staging-last`

Die Namen, die der Ersatz liest, stehen auch in der Namensliste `tools/geheimnisse.json`. Standardwerte stehen in `scripts/ersatz/einstellungen.mjs`.

### Beide Seiten, derselbe Wert

| Name | Herkunft |
|---|---|
| `ERSATZ_ZUGANG` | zufällig erzeugt, etwa `openssl rand -hex 32`; nie ein echter Anbieter-Schlüssel |
| `ELEVENLABS_TOOL_TOKEN` | zufällig erzeugt |
| `ELEVENLABS_INIT_WEBHOOK_TOKEN` | zufällig erzeugt |
| `ELEVENLABS_AGENT_ID` | frei gewählte Kennung |
| `STRIPE_STARTER_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID` | frei gewählte, verschiedene Kennungen |

### Ersatz

| Name | Herkunft |
|---|---|
| `PORT` | vom Dienst vorgegeben |
| `HERMES_ADRESSE` | öffentliche Adresse des Hermes-Dienstes |
| `ERSATZ_ZUGANG` | Pflicht, sonst endet der Start mit Exit-Code 1 |
| `ERSATZ_STRIPE_GEHEIMNIS` | Pflicht, sonst endet der Start mit Exit-Code 1; zufällig erzeugt |
| `ERSATZ_TELNYX_SCHLUESSEL` | privater Ed25519-Schlüssel als PKCS#8 (Base64 der DER-Form oder PEM), etwa `openssl genpkey -algorithm ed25519 -outform DER \| base64`; damit übersteht der Schlüssel einen Neustart |
| `ERSATZ_ADRESSE` | öffentliche https-Adresse des Ersatz-Dienstes; in `staging-last` Pflicht, weil Hermes sonst jedes MCP-Token ablehnt |
| `ERSATZ_GESPRAECH_MS`, `ERSATZ_FEHLERQUOTE`, `ERSATZ_RUECKFRAGE_ANTEIL`, `ERSATZ_WARTEZEIT_MS_*` | freiwillig; Namen und Standard in `scripts/ersatz/einstellungen.mjs` |

### Hermes

| Name | Herkunft |
|---|---|
| `TELNYX_API_BASE`, `ELEVENLABS_API_BASE`, `ANTHROPIC_BASE_URL`, `WORKOS_API_BASE`, `STRIPE_API_BASE`, `EXA_API_BASE` | Adresse des Ersatzes |
| `TELNYX_API_KEY`, `STRIPE_SECRET_KEY`, `ELEVENLABS_API_KEY` | Wert von `ERSATZ_ZUGANG` |
| `TELNYX_PUBLIC_KEY` | Antwort von `GET /ersatz/telnyx-schluessel` |
| `STRIPE_WEBHOOK_SECRET` | Wert von `ERSATZ_STRIPE_GEHEIMNIS` |
| `OAUTH_ISSUER_URL` | Wert von `ERSATZ_ADRESSE` |
| `MCP_AUTH` | `oauth` |
| `ANTHROPIC_API_KEY`, `EXA_API_KEY`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | erfundene Werte, der Ersatz prüft sie nicht |
| `SESSION_SECRET` | zufällig erzeugt |
| `DATABASE_URL` | Datenbank von `staging-last`, nie die einer Umgebung mit echten Kunden |
| `PUBLIC_URL` | öffentliche https-Adresse des Hermes-Dienstes, derselbe Wert wie `HERMES_ADRESSE` |
| `MINUTEN_STARTER`, `MINUTEN_PRO` | Minutenkontingent je Tarif, frei gewählt; ohne Wert sind alle Anrufe gesperrt |
| `ELEVENLABS_INBOUND_SIP_USER`, `ELEVENLABS_INBOUND_SIP_PASSWORD` | erfundene Werte; ohne sie weist Hermes eingehende Anrufe ab (Mindestlängen: `src/elevenlabs/inbound-path-decision.ts`) |
| `OUTAGE_ALERT_WINDOW_MS` | `0`, wenn `staging-last` keinen Alarmkanal hat, sonst bricht der Start ab (`src/boot-guard.ts`) |
| `TELNYX_CALL_CONTROL_APP_ID`, `TELNYX_CONNECTION_ID`, `TELNYX_ACCOUNT_SID`, `TELNYX_SIP_TRUNK_USERNAME`, `TELNYX_SIP_TRUNK_PASSWORD`, `STRIPE_NUMBER_SETUP_PRICE_ID` | erfundene Werte |
| `MULTI_TENANT`, `SELF_SERVICE_ENABLED`, `PROVISIONING_ENABLED`, `ELEVENLABS_OUTBOUND_ENABLED`, `ELEVENLABS_OUTBOUND_UEBER_TELNYX`, `ELEVENLABS_OUTBOUND_VORSPANN`, `ELEVENLABS_NUMBER_REGISTRATION_ENABLED` | `true` |
| `DEV_LOGIN_ENABLED`, `SKIP_TWILIO_SIGNATURE_CHECK` | `false` |

## Lasttreiber: ein Kunde, eine E-Mail

Hermes schickt selbst kein `login_hint`. Der Treiber hängt `login_hint=<E-Mail>` an die Adresse an, auf die Hermes beim Login weiterleitet, und nennt dieselbe E-Mail am `authorization_endpoint` der MCP-Anmeldung. Nur dann gehören Web-Sitzung und MCP-Token zum selben Kunden. Ohne `login_hint` entsteht ein neuer Kunde.

Der Staging-Lastlauf (`scripts/last/staging.mjs`) liest zwei Werte: das Secret `STAGING_ERSATZ_ZUGANG` (derselbe Wert wie `ERSATZ_ZUGANG`) und die Variable `STAGING_ERSATZ_ADRESSE` (derselbe Wert wie `ERSATZ_ADRESSE`). Fehlt einer, startet kein Lauf. Auf dem Staging-Hermes muss `LOGIN_RATE_LIMIT_PER_MIN` (Quelle: `src/konfiguration/rohwerte-auth.ts`) höher stehen als das Doppelte der höchsten Kundenrate je Minute der gewählten Art (Quelle: `scripts/last/arten.mjs`): Jeder Kunde schickt zwei `/auth`-Anfragen von derselben Adresse (Start und Rückleitung des Logins), jeder Web-Besuch noch einmal zwei (die Besuche steigen mit der Zahl der angelegten Kunden, Anteil: `ANTEILE` in `scripts/last/arten.mjs`), dazu kommt die eine Vorabprüfung. In `spitze` melden sich außerdem die Neukunden der Welle (Szenario `neukunden`) zugleich an. Sonst endet jeder Kunde über der Grenze mit `login_begrenzt`.

Alle Kunden kommen von einer Adresse. Darum zählt auch die allgemeine Drossel je Adresse: `RATE_LIMIT_PER_MIN` (Quelle: `src/app.js`, gilt je Instanz, bei mehreren Instanzen `SERVER_INSTANCES` beachten) muss über den Anfragen je Minute liegen, die der Lauf schickt. Das sind die höchste Kundenrate je Minute mal rund 15 Kontostand-Abfragen je Minute (eine alle 4 s) mal die Minuten bis zur Nummer, dazu Login, Abo und Token je Kunde. Wird sie überschritten, melden die Kunden `kontostand_begrenzt`, `abo_begrenzt` oder `login_begrenzt`.

## Bestand anlegen

Der Workflow `bestand` (`.github/workflows/bestand.yml`) füllt die Staging-Datenbank mit Testkunden samt Anrufverlauf. Stufen, Anrufe je Kunde, Gesprächsdauer, Gleichzeitigkeit und Größengrenze stehen in `scripts/last/bestand-stufen.mjs`; Testkunden tragen die E-Mail `k6-bestand-<laufende Nummer>@last.invalid` (Quelle: `bestandEmail` in `scripts/last/kundenweg.js`). Er braucht diese Werte:

- Am Ersatz `ERSATZ_GESPRAECH_MS` höchstens `GESPRAECH_MS_HOECHSTENS` (Quelle: `scripts/last/bestand-stufen.mjs`); sonst bricht das Anlegen mit `gespraech_zu_lang` ab. Vor einem Lauf A–C wieder den Standard setzen (Quelle: `scripts/ersatz/einstellungen.mjs`, `server.mjs`).
- In `staging-last` `MAX_NUMBERS` mindestens die Kunden der Stufe und `MAX_NUMBERS_PER_TENANT` (Quelle: `src/konfiguration/rohwerte-provisioning.ts`), `MAX_CALLS_PER_HOUR` (Quelle: `src/konfiguration/rohwerte-safety.ts`) mindestens die Anrufe je Kunde, `MINUTEN_STARTER` für diese Anrufe, und die Drosseln `RATE_LIMIT_PER_MIN` und `LOGIN_RATE_LIMIT_PER_MIN` passend zur Gleichzeitigkeit `GLEICHZEITIG` (Quelle: `scripts/last/bestand-stufen.mjs`).
- Das Secret `STAGING_DATENBANK_URL`: die externe Adresse der Datenbank von `staging-last` (im Render-Dashboard „External Database URL“, nicht die interne `DATABASE_URL`, die ein GitHub-Runner nicht erreicht), mit `?sslmode=require`; ohne verifizierte TLS-Verbindung öffnet das Skript sie nicht. Sie erscheint in keiner Ausgabe.

Das Anlegen bricht vor dem ersten Kunden ab, wenn Staging nicht `attrappe` meldet, schon Testkunden da sind (dann erst `loeschen`) oder die Datenbank die Größengrenze erreicht hat. Die Zusammenfassung nennt Kunden, gezählte Anrufe, Laufzeit und `pg_database_size` vorher und nachher.

## Bestand löschen

Der Workflow `bestand` mit der Stufe `loeschen` entfernt genau die Testkunden wieder. Gewählt werden Mandanten, deren Konten alle eine E-Mail nach dem Muster `TESTKUNDE_EMAIL_MUSTER` (Quelle: `scripts/last/bestand-datenbank.mjs`) tragen; Kunden anderer Läufe, die Probe und gemischte Mandanten bleiben. Er braucht die Secrets `RENDER_API_KEY` und `STAGING_DATENBANK_URL`.

Während des Löschens ist `hermes-staging` kurz ausgesetzt, damit kein Flush gelöschte Zeilen zurückschreibt; danach wird der Dienst wieder fortgesetzt, auch wenn das Löschen scheitert. Ein Anlegen (S1 bis S3) sperrt `loeschen` nicht (andere Gruppe, Quelle: `bestand.yml`); `loeschen` also nicht starten, solange ein Anlegen läuft oder wartet. Ein Anlegen, das erst danach startet, läuft neben `loeschen` (Preis, vermeiden: nicht während `loeschen` starten). Damit ein Mandant nicht je Tabelle die ganze Tabelle liest, legt `loeschen` vorab Hilfsindizes auf `tenant_id` und die Fremdschlüssel-Spalten an und entfernt sie danach wieder (Präfix `HILFSINDEX_VORSATZ`, Quelle: `scripts/last/bestand-datenbank.mjs`). Gelöscht wird in Gruppen (`LOESCHEN_GRUPPE`, Quelle: `scripts/last/bestand-datenbank.mjs`), je Gruppe eine Transaktion; ein erneutes `loeschen` räumt einen Rest ab. Von `audit_log` gehen nur Zeilen mit der `tenant_id` eines gelöschten Testmandanten und Zeilen ohne `tenant_id`, deren `actor_sub` ein Konto dieser Mandanten ist; ein Abgleich über den Freitext `detail` findet nicht statt. Nachtlauf und Push-Läufe von `staging.yml` warten, solange `loeschen` läuft (Quelle der Gruppen: `bestand.yml`, `staging.yml`); der Nachtlauf kann sich deshalb verspäten, und Better Stack kann den Heartbeat Nachtlauf als verspätet melden. Preis: GitHub hält je Gruppe nur einen wartenden Lauf; ein wartender Push-Deploy oder Nachtlauf kann von einem weiteren wartenden Eintrag in derselben Gruppe ersetzt werden, auch vom ersten `loeschen`, das in die Gruppe kommt, während schon ein Lauf läuft und ein zweiter wartet (der wartende Deploy wird abgebrochen und der gemergte Stand nicht nach Staging gebaut); `loeschen` also erst starten, wenn in `staging-push` kein Lauf mehr wartet, und danach bei Bedarf den Deploy neu anstoßen, und ein von Hand gestarteter `staging.yml`-Lauf ohne Lastlauf liegt in keiner dieser Gruppen und deployt auch während `loeschen`; vor `loeschen` also keinen solchen Lauf starten. Der Ersatz behält seine Nummern und Stripe-Kunden. `pg_database_size` sinkt ohne `VACUUM FULL` kaum; die Zusammenfassung nennt die Größe vorher und nachher.

## `GET /ersatz/pfade`

Liste aller Wege des Ersatzes (`dienst`, `methode`, `vorlage` in OpenAPI-Form), ohne Zugang, ohne Geheimnisse. Die Weiche nimmt nur Anfragen an, die zu einem Eintrag passen. Der Test `test/last/ersatz-beschreibung-abdeckung.test.js` prüft jeden Eintrag gegen die festen Fassungen der Anbieter-Beschreibungen.

Die festen Fassungen liegen unter `test/last/anbieter-beschreibungen/`; Quelle und Abrufdatum stehen in jeder Datei. Neu erzeugt werden sie mit `node test/last/anbieter-beschreibungen/erzeugen.mjs <anbieter> <originaldatei> <quelle> <abgerufen>`.

## `GET /status`

| Feld | Bedeutung |
|---|---|
| `cpu` | CPU-Last des Ersatzes in Prozent aller Kerne, gemessen über das letzte Zeitfenster; dauerhaft hoch heißt, der Dienst ist zu klein |
| `offeneAnfragen` | gerade offene Anfragen, die Status-Abfrage eingeschlossen |
| `fehlerquote` | wirksamer Anteil erfundener Fehler in Prozent |
| `rueckfrageAnteil` | wirksamer Anteil der Anrufe mit Rückfrage in Prozent (`ERSATZ_RUECKFRAGE_ANTEIL`); der Staging-Lastlauf startet nur, wenn er `ANTEILE.rueckfrageProzent` (Quelle: `scripts/last/arten.mjs`) gleicht |
| `gespraechMs` | wirksame mittlere Gesprächsdauer |
| `unbekanntePfade` | Pfade, die der Ersatz nicht kennt (Antwort `501`); nach einem Smoke-Lauf soll die Liste leer sein |

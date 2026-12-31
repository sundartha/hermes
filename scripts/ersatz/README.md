# Ersatz-Server für den Lasttest

Ein Server spielt Telnyx, ElevenLabs, Anthropic, WorkOS (samt OAuth-Aussteller für MCP), Stripe, Exa und den Mailversand von Brevo nach, damit Hermes im Lasttest ohne echte Anrufe, SMS oder Zahlungen läuft.

**Warnung:** Der Ersatz gehört nur in eine Umgebung ohne echte Kunden und ohne echte Anbieter-Schlüssel. Sein OAuth-Aussteller gibt jedem, der eine E-Mail nennt, ein Token.

## Start

```
npm run ersatz
```

Als Render-Dienst: Größe Standard (2 GB), Startbefehl `npm run ersatz`. Der Ersatz hält den Bestand im Arbeitsspeicher, und bei der größten Stufe (`scripts/last/bestand-stufen.mjs`) passt er nicht in Starter. Die Heap-Grenze steht im Skript `ersatz` in `package.json`, damit sie nicht von der Vorgabe von Node abhängt.

## Werte der Gruppe `staging-last`

Die Namen, die der Ersatz liest, stehen auch in der Namensliste `tools/geheimnisse.json`. Standardwerte stehen in `scripts/ersatz/einstellungen.mjs`.

### Beide Seiten, derselbe Wert

| Name | Herkunft |
|---|---|
| `ERSATZ_ZUGANG` | zufällig erzeugt, etwa `openssl rand -hex 32`; nie ein echter Anbieter-Schlüssel |
| `ELEVENLABS_TOOL_TOKEN` | zufällig erzeugt |
| `ELEVENLABS_INIT_WEBHOOK_TOKEN` | zufällig erzeugt |
| `ELEVENLABS_WEBHOOK_SECRET` | derselbe Wert wie am Dienst `hermes-staging`; damit signiert der Ersatz die fertigen Gespräche. Fehlt es, sagt er das beim Start und meldet keine, der Lasttest misst dann den Weg ohne Meldung |
| `ELEVENLABS_AGENT_ID` | frei gewählte Kennung |
| `TELNYX_SIP_TRUNK_CONNECTION_ID` | frei gewählte Kennung der SIP-Verbindung, über die ElevenLabs wählt; nur an ihr erkennt Hermes die Meldungen zu diesen Anrufen als eigene. Für `OUTBOUND_WEG=elevenlabs` nötig |
| `STRIPE_STARTER_PRICE_ID`, `STRIPE_PLUS_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID` | frei gewählte, verschiedene Kennungen, je Tarif genau eine; eine Liste mit Komma versteht der Ersatz nicht |

### Ersatz

| Name | Herkunft |
|---|---|
| `PORT` | vom Dienst vorgegeben; `0` holt einen freien Port vom Betriebssystem, die Startzeile nennt ihn |
| `HERMES_ADRESSE` | öffentliche Adresse des Hermes-Dienstes; für den Lasttest nötig. Ohne sie spielt der Ersatz keine ausgehenden Anrufe durch und sagt das beim Start |
| `ERSATZ_ZUGANG` | Pflicht, sonst endet der Start mit Exit-Code 1 |
| `ERSATZ_STRIPE_GEHEIMNIS` | Pflicht, sonst endet der Start mit Exit-Code 1; zufällig erzeugt |
| `ERSATZ_TELNYX_SCHLUESSEL` | privater Ed25519-Schlüssel als PKCS#8 (Base64 der DER-Form oder PEM), etwa `openssl genpkey -algorithm ed25519 -outform DER \| base64`; damit übersteht der Schlüssel einen Neustart |
| `ERSATZ_ADRESSE` | öffentliche https-Adresse des Ersatz-Dienstes; in `staging-last` Pflicht, weil Hermes sonst jedes MCP-Token ablehnt |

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
| `WORKOS_MANAGEMENT_API_KEY` | erfundener Wert, der Ersatz prüft ihn nicht |
| `STRIPE_PUBLISHABLE_KEY` | erfundener Wert, der mit `pk_test_` beginnt, sonst bricht der Start in Staging ab (`src/konfiguration/boot-guard.ts`) |
| `SESSION_SECRET` | zufällig erzeugt |
| `DATABASE_URL` | im Lastmodus die Datenbank `hermes_last`; der Wert steht am Dienst und nicht in der Gruppe, `scripts/last/modus.mjs` stellt ihn um. Nie die Datenbank einer Umgebung mit echten Kunden |
| `PUBLIC_URL` | öffentliche https-Adresse des Hermes-Dienstes, derselbe Wert wie `HERMES_ADRESSE` |
| `MINUTEN_STARTER`, `MINUTEN_PLUS`, `MINUTEN_PRO` | Minutenkontingent je Tarif, frei gewählt; eine einzelne Zahl gilt für alle Preise des Tarifs; ohne Wert sind alle Anrufe gesperrt |
| `ELEVENLABS_INBOUND_SIP_USER`, `ELEVENLABS_INBOUND_SIP_PASSWORD` | erfundene Werte; ohne sie weist Hermes eingehende Anrufe ab (Mindestlängen: `src/begriffe/inbound-path-decision.ts`) |
| `OUTAGE_ALERT_WINDOW_MS` | `0`, wenn `staging-last` keinen Alarmkanal hat, sonst bricht der Start ab (`src/konfiguration/boot-guard.ts`) |
| `TELNYX_CALL_CONTROL_APP_ID`, `TELNYX_CONNECTION_ID`, `TELNYX_ACCOUNT_SID`, `TELNYX_SIP_TRUNK_USERNAME`, `TELNYX_SIP_TRUNK_PASSWORD`, `STRIPE_NUMBER_SETUP_PRICE_ID` | erfundene Werte |
| `MULTI_TENANT`, `SELF_SERVICE_ENABLED`, `PROVISIONING_ENABLED`, `ELEVENLABS_OUTBOUND_ENABLED`, `ELEVENLABS_OUTBOUND_UEBER_TELNYX`, `ELEVENLABS_OUTBOUND_VORSPANN`, `ELEVENLABS_NUMBER_REGISTRATION_ENABLED` | `true` |
| `OUTBOUND_WEG` | `elevenlabs`: ElevenLabs wählt, so fährt der Nachbau; `telnyx_vorspann`: Hermes wählt selbst über `/v2/calls` |
| `DEV_LOGIN_ENABLED`, `SKIP_TWILIO_SIGNATURE_CHECK` | `false` |

## Lasttreiber: ein Kunde, eine E-Mail

Hermes schickt selbst kein `login_hint`. Der Treiber hängt `login_hint=<E-Mail>` an die Adresse an, auf die Hermes beim Login weiterleitet, und nennt dieselbe E-Mail am `authorization_endpoint` der MCP-Anmeldung. Nur dann gehören Web-Sitzung und MCP-Token zum selben Kunden. Ohne `login_hint` entsteht ein neuer Kunde.

Jede Art des Staging-Lastlaufs (`scripts/last/staging.mjs`) braucht dieselben Zugänge:

| Name | Herkunft |
|---|---|
| Secret `STAGING_STATUS_TOKEN` | Schlüssel für `GET /intern/status` von `staging-last` |
| Secret `STAGING_ERSATZ_ZUGANG` | derselbe Wert wie `ERSATZ_ZUGANG` |
| Variable `STAGING_ERSATZ_ADRESSE` | derselbe Wert wie `ERSATZ_ADRESSE` |
| Secret `STAGING_DATENBANK_URL` | externe Adresse der normalen Datenbank von Staging mit `?sslmode=require`, siehe unten |
| Secrets `STAGING_METRIK_URL`, `STAGING_METRIK_TOKEN` | Leseadresse und Token der Servermesswerte in Grafana, von Staging und für den Abgleich nach `nacht` auch von der Produktion |
| Secret `RENDER_API_KEY` | Schlüssel für die Render-API |

Den Commit (`GITHUB_SHA`) setzt GitHub selbst.

`STAGING_DATENBANK_URL` ist im Render-Dashboard die „External Database URL“, nicht die interne `DATABASE_URL`, die ein GitHub-Runner nicht erreicht. Sie nennt immer die normale Datenbank; die Adresse von `hermes_last` leitet der Lauf daraus ab (`scripts/last/lastdatenbank.mjs`) und liest nur dort. Ohne verifizierte TLS-Verbindung öffnet er die Datenbank nicht. Keine der beiden Adressen erscheint in keiner Ausgabe.

Vor dem ersten Kunden prüft der Lauf alles, was er braucht (`scripts/last/vorab.mjs`), und nennt alle Mängel in einer Zeile: `Staging-Lastlauf abgebrochen: <grund>: <Satz> | <grund>: <Satz>`. Fehlt ein Zugang, endet er vor der ersten Anfrage.

Laufen `hermes-ersatz` oder `hermes-staging` nicht mit dem Commit des Laufs, liefert der Lauf ihn selbst aus, sofern sonst nichts fehlt: zuerst den Ersatz, danach Staging, weil Staging den Ersatz beim Start anspricht. Er wartet je Dienst höchstens 20 Minuten und prüft danach alles noch einmal. Beide Dienste bleiben nach dem Lauf auf diesem Commit, bis der nächste ausgeliefert wird.

| Grund | Was zu tun ist |
|---|---|
| `zugaenge_fehlen` | Die genannten Namen im Repository anlegen. |
| `stand_nicht_erreicht` | Der genannte Dienst läuft auch nach dem Ausliefern nicht mit dem Commit des Laufs. Seinen Deploy bei Render ansehen. |
| `ausliefern_abgelehnt` | Render hat den Auftrag für den genannten Dienst mit dem genannten HTTP-Status abgelehnt. Prüfen, ob `RENDER_API_KEY` ausliefern darf. |
| `render_dienst_unbekannt` | Render nennt keinen Dienst dieses Namens. Prüfen, ob es ihn gibt und ob `RENDER_API_KEY` ihn sehen darf. |
| `staging_ohne_datenbank` | Eine Instanz von Staging erreicht ihre Datenbank nicht. `DATABASE_URL` am Dienst `hermes-staging` prüfen und ob die Datenbank läuft. |
| `status_token_abgelehnt` | `STAGING_STATUS_TOKEN` stimmt nicht mit dem Schlüssel von `staging-last` überein. |
| `anrufe_nicht_belegt_ohne_echte_telefonie` | Staging telefoniert echt, ist gesperrt oder nennt die Lage nicht. Einstellungen von `staging-last` prüfen. |
| `ersatz_nicht_angebunden` | Der Login von Staging führt nicht zum Ersatz. Dessen Adresse in `staging-last` mit `STAGING_ERSATZ_ADRESSE` vergleichen. |
| `grenzwerte_unerwartet` | Die Meldung nennt je Instanz Name, Ist und Soll. Staging mit `ART=<art> node scripts/last/modus.mjs last` umstellen. Was der Befehl nicht setzt (etwa `TELNYX_PLAETZE`), in `staging-last` anpassen und Staging neu ausliefern (siehe „Soll je Art“). |
| `instanzen_unerwartet` | Bei Render läuft eine andere Zahl von Instanzen als das Soll der Art. Staging mit `ART=<art> node scripts/last/modus.mjs last` umstellen. |
| `umstellen_gescheitert` | Render hat den genannten Schritt beim Umstellen mit dem genannten HTTP-Status abgelehnt. Prüfen, ob `RENDER_API_KEY` `hermes-staging` ändern darf und ob Render gestört ist. |
| `modus_nicht_erreicht`, `deploy_gescheitert` | Nach dem Umstellen läuft Staging nicht im verlangten Modus, die Meldung nennt, was fehlt. Den Deploy bei Render ansehen, danach den Befehl noch einmal starten: den Lastmodus über den Job der Art, den Normalmodus über den Ablauf „staging“ auf `master`. |
| `instanzen_antworten_nicht` | Bei Render laufen genug Instanzen, aber auf `/intern/status` haben sich weniger gemeldet. Prüfen, ob alle bereit sind. |
| `statusroute_nicht_lesbar` | `/intern/status` antwortet ohne lesbares JSON. Protokoll von `hermes-staging` ansehen. |
| `render_nicht_lesbar` | Die Meldung nennt den HTTP-Status von Render. Prüfen, ob `RENDER_API_KEY` gültig ist und den Dienst lesen darf. |
| `render_dienst_unerwartet` | Der Dienst bei Render ist nicht `hermes-staging`. Kennung und Adresse in `scripts/last/ziel.mjs` prüfen. |
| `autodeploy_an` | Auto-Deploy von `hermes-staging` abschalten, sonst wechselt der Stand mitten im Lauf. |
| `metrik_nicht_erreichbar`, `metrik_unlesbar` | `STAGING_METRIK_URL` und `STAGING_METRIK_TOKEN` prüfen und ob Staging Messwerte sendet. |
| `datenbank_nicht_erreichbar`, `datenbank_fehler`, `datenbank_ohne_tls` | `STAGING_DATENBANK_URL` prüfen (siehe oben). |
| `datenbank_adresse_unbrauchbar` | Die Meldung nennt, welche Adresse zu berichtigen ist: `STAGING_DATENBANK_URL` ist nicht lesbar, nennt keine Datenbank oder selbst `hermes_last`, oder `DATABASE_URL` fehlt am Dienst `hermes-staging` oder ist nicht lesbar. |
| `datenbank_instanz_verschieden` | `DATABASE_URL` am Dienst und `STAGING_DATENBANK_URL` nennen nicht dieselbe Postgres-Instanz bei Render (`dpg-…`), etwa nach einer Wiederherstellung. Die veraltete Adresse berichtigen. |
| `abfragen_…` | siehe „Teuerste Datenbankabfragen“ |
| `ersatz_…` | siehe nächste Tabelle |

Fehlerquote, Rückfrage-Anteil, Gesprächsdauer, Wartezeiten und die Grenzen von Stripe stellt jeder Staging-Lastlauf und der Nachbau, auch beim Anlegen des Bestands, vor dem ersten Kunden selbst ein (`POST /ersatz/einstellungen`) und liest sie über `GET /status` zurück. Von Hand ist nichts zu setzen. Die Werte stehen in `scripts/last/arten.mjs` (`ersatzWerte` je Art, `ERSATZ_WERTE_BESTAND`). Klappt das nicht, startet keine Last:

| Grund | Was zu tun ist |
|---|---|
| `ersatz_veraltet` | Der Stand des Ersatzes kennt den Weg nicht. `hermes-ersatz` bei Render auf einen Stand ausliefern, der ihn kennt. |
| `ersatz_einstellungen_nicht_bestaetigt` | Die Meldung nennt den HTTP-Status des Setzens oder Name, Soll und Ist. Bei `400` kennt der Ersatz eine der Einstellungen noch nicht: `hermes-ersatz` bei Render auf den Stand des Laufs ausliefern. |
| `ersatz_zugang_abgelehnt` | `STAGING_ERSATZ_ZUGANG` stimmt nicht mit `ERSATZ_ZUGANG` überein. |
| `ersatz_nicht_erreichbar` | Prüfen, ob `hermes-ersatz` läuft und `STAGING_ERSATZ_ADRESSE` stimmt. |

### Wartezeiten und Budgets

Jeder Lastlauf und der Nachbau fahren mit `wartezeiten: echt`, der Bestand wird mit `aus` angelegt. Bewertet wird nur der Anteil von Hermes:

- **Budget:** Wartet eine Route auf einen Anbieter, steigt ihr Budget um die hinterlegte p95-Wartezeit dieser Wege. Das betrifft `route_place_call` (ElevenLabs nach dem Ausgang der Nummer fragen und den Anruf beauftragen, also `OUTBOUND_WEG=elevenlabs`) und `route_app_login` (Anmeldung bei WorkOS). `route_anruf_ergebnis` wartet nur in Läufen mit Belegen auf das Sprachmodell, also in der Art `ausfall` und in der Überlaststufe von `stress`: Nur dort lesen die Testkunden auch das Ergebnis eingehender Anrufe, und das wird übersetzt. In allen anderen Läufen bleibt ihr Budget bei 500 ms. Budgets und Zuordnung stehen in `scripts/last/ergebnis.js`, die Wartezeiten in `scripts/ersatz/wartezeiten.mjs`. `istMs` und `mittelMs` bleiben die vollen Messwerte.
- **Kapazitätskurve:** `httpP95Ms` ist die höchste p95 der Routen mit Budget, nach Abzug derselben Wartezeit.
- **Bisherige Methode:** Mit `OUTBOUND_WEG=telnyx_vorspann` wartet `place_call` länger, nämlich auf Sprachausgabe und Wählen. `route_place_call` kann dann rot werden, ohne dass etwas kaputt ist. Das betrifft auch Staging, solange es auf die bisherige Methode zurückgestellt ist (`docs/RUNBOOK-OUTBOUND.md`, „Anrufweg umstellen“), und Vergleiche mit einem Stand, der den neuen Weg nicht kennt.
- **Ältere Ergebnisse** von `route_place_call` und `route_app_login` aus Läufen ohne Wartezeiten sind nicht vergleichbar. Dasselbe gilt für `httpP95Ms` der Überlaststufe aus Läufen, in denen das Budget von `route_anruf_ergebnis` die Wartezeit noch nicht enthielt.
- **Wenige Anrufe:** Die p95 liegt dann fast beim höchsten Wert. Ein kurzer Lauf kann deshalb selten rot werden, ohne dass Hermes langsamer ist.
- **Leere Datenbank:** Der erste Anruf wartet zusätzlich einmal auf das Sprachmodell, das die Oberflächentexte erzeugt. Im Nachbau trifft das jeden Stand.

### Soll je Art

Vor jeder Art liest der Lauf die Zahl der laufenden Instanzen bei Render und die wirksamen Grenzwerte jeder Instanz aus `GET /intern/status` (Feld `grenzen`). Beides muss dem Soll in `scripts/last/soll.mjs` entsprechen. Im Lastmodus steht am Dienst außerdem `DATABASE_URL` mit der Datenbank `hermes_last` und `RETENTION_DAYS=0`, damit Hermes keine Anrufe des Bestands wegen ihres Alters löscht. Alle Arten außer `grenzen` haben dieselben Werte und laufen mit einer Instanz, nur `skalieren` beginnt mit zwei; für `grenzen` siehe „Art `grenzen`“.

`node scripts/last/modus.mjs` stellt `hermes-staging` um und liefert aus, wenn etwas abweicht. Es ändert die Variablengruppe, die Werte am Dienst und die Zahl der Instanzen; Werte am Dienst gehen denen der Gruppe vor. In `DATABASE_URL` tauscht es nur den Datenbanknamen.

- `ART=<art> node scripts/last/modus.mjs last` stellt den Lastmodus der Art her: Gruppe `staging-last` und das Soll der Art. Es braucht dieselben Zugänge wie der Lastlauf.
- `node scripts/last/modus.mjs normal` stellt den Normalmodus her: Gruppe `staging-echt`, eine Instanz und die Werte aus `render-staging.yaml`. Steht in `DATABASE_URL` `hermes_last`, kommt der Name aus `STAGING_DATENBANK_URL` hinein, sonst bleibt sie, wie sie ist. Es braucht `RENDER_API_KEY`, `STAGING_STATUS_TOKEN`, `STAGING_DATENBANK_URL` und `GITHUB_SHA`.

Der Ablauf „Lasttest“ ruft beides selbst auf (siehe „Reihe gegen Staging“), der Ablauf „staging“ ruft `normal` auf, bevor er baut und prüft. Last gegen Staging startet nur über den Ablauf „Lasttest“, weil nur er Staging belegt: Sonst kann „staging“ mitten in der Last auf echte Telefonie umstellen.

Auf dem Staging-Hermes muss `LOGIN_RATE_LIMIT_PER_MIN` (Quelle: `src/konfiguration/rohwerte-auth.ts`) höher stehen als das Doppelte der höchsten Kundenrate je Minute der gewählten Art (Quelle: `scripts/last/arten.mjs`): Jeder Kunde schickt zwei `/auth`-Anfragen von derselben Adresse (Start und Rückleitung des Logins), jeder Web-Besuch noch einmal zwei (die Besuche steigen mit der Zahl der angelegten Kunden, Anteil: `ANTEILE` in `scripts/last/arten.mjs`), dazu kommt die eine Vorabprüfung. In `spitze` melden sich außerdem die Neukunden der Welle (Szenario `neukunden`) zugleich an. Sonst endet jeder Kunde über der Grenze mit `login_begrenzt`.

Alle Kunden kommen von einer Adresse. Darum zählt auch die allgemeine Drossel je Adresse: `RATE_LIMIT_PER_MIN` (Quelle: `src/app.js`, gilt je Instanz) muss über den Anfragen je Minute liegen, die der Lauf schickt. Das sind die höchste Kundenrate je Minute mal rund 15 Kontostand-Abfragen je Minute (eine alle 4 s) mal die Minuten bis zur Nummer, dazu Login und Token je Kunde und bei neuen Kunden drei Anfragen für das Abo (Kasse öffnen, zustimmen, zurückkommen). Wird sie überschritten, melden die Kunden `kontostand_begrenzt`, `abo_begrenzt` oder `login_begrenzt`.

## Bestandskunden im Staging-Lastlauf

Außer in der Art `grenzen` zählt der Staging-Lastlauf vor der Last den Bestand in `hermes_last` (siehe „Reihe gegen Staging“) und lässt die meisten Kundenwege von Kunden daraus gehen, die schon einen Anruf haben. Den Anteil neuer Kunden nennt `ANTEILE` in `scripts/last/arten.mjs`. Gibt es keinen solchen Kunden, legt der Lauf nur neue an; das Ergebnis nennt beide Zahlen (`kundenwege`). Er braucht dafür:

- Im Lastmodus `MINUTEN_STARTER` (`scripts/last/soll.mjs`) über dem Verbrauch eines Bestandskunden aus dem Abbild **und allen Läufen seit dem letzten Aufbau von `hermes_last`**, dazu die Anrufe des neuen Laufs. Nach einem Neustart des Ersatzes beginnt für Bestandskunden kein neuer Abrechnungszeitraum, der Verbrauch wächst also weiter. Reicht der Wert nicht, weist Hermes ihre Anrufe ab.
- Am Ersatz einen festen `ERSATZ_TELNYX_SCHLUESSEL`. Sonst passt nach einem Neustart des Ersatzes `TELNYX_PUBLIC_KEY` nicht mehr, und Hermes lehnt seine Meldungen ab.

## Lasttest

Der Ablauf „Lasttest“ (`.github/workflows/lasttest.yml`) misst, was bei `was` gewählt ist: `vergleich` vergleicht zwei Stände im Nachbau, `ansturm` schickt neue Käufer durch den Nachbau, alles andere fährt eine Reihe von Arten gegen Staging.

### Ansturm neuer Käufer

Mit `ansturm` misst der Ablauf den Commit des Laufs, die Zahl der Käufer je Durchgang steht in `kaeufer`. Jede Nacht um 1:23 Uhr UTC startet er außerdem von selbst mit 1000 Käufern, neben dem Vergleich zweier Stände. Er wartet nicht auf Staging. Vorher liest der Job `groesse` bei Render, wie viele Server die Produktion hat und wie groß sie und die Datenbank sind (`scripts/last/produktionsgroesse.mjs`, nur lesend mit `RENDER_API_KEY`). Lässt sich das nicht lesen oder kennt er den Plan nicht, ist er rot, nennt den Grund, und es wird nichts gemessen. Ältere Datenbanken meldet Render unter dem alten Plannamen, etwa `basic_256mb` statt `0.1c-256mb`. Der Job kennt `basic_256mb`, `basic_1gb`, `pro_4gb` und `basic_4gb`; ihre Größen stehen in der [Doku von Render](https://render.com/docs/compute-plans.md?tab=postgres).

Von Hand lässt sich mit `groesse` statt der Produktion „3 Server, Datenbank mit 1 Kern“ wählen: drei Server mit je 0,5 CPU und 512 MB, dazu eine Datenbank mit 1 CPU und 4096 MB (Plan `pro_4gb`). Der Job `groesse` läuft auch dann und muss gelingen. Gemessen wird aber die gewählte Größe. Mit den Läufen in der Größe der Produktion wird ein solcher Lauf nicht verglichen, solange sich die Größen unterscheiden.

Gemessen wird in fünf Durchgängen, jeder auf einem eigenen GitHub-Rechner. Scheitert einer, laufen die übrigen zu Ende. Jeder legt seinen Ergebnisordner als Artefakt `lasttest-ansturm-durchgang-<n>` ab. Danach fasst `scripts/last/ansturm-lauf.mjs` sie zusammen: Die Seite des Laufs nennt, wie viele Käufer im Durchschnitt ankamen, und je Durchgang Ankunft, Wartezeit, Rufnummern und ob er gültig ist. Dieselben Angaben stehen mit Commit, Größe und Zahl der Käufer in `lauf.json` im Artefakt `lasttest-ansturm`.

- Nur gültige Durchgänge zählen im Durchschnitt. Sind es weniger als drei, beginnt die Seite mit „Ungültig: …“, und der Lauf zeigt eine Warnung, wird deswegen aber nicht rot.
- Hat ein Durchgang kein Ergebnis, ist der Lauf rot. Die Seite nennt den Durchgang und den Grund aus seinem `bericht.md`. Mit „Re-run failed jobs“ lässt er sich allein wiederholen, die Zusammenfassung läuft dann noch einmal.
- Kommen weniger Käufer an als zuvor und ist der Abstand größer als die übliche Schwankung, ist der Lauf rot (`scripts/last/ansturm-urteil.mjs`). Ein niedriges Ergebnis allein macht ihn nicht rot. Die Seite nennt beide Zahlen, die Schwankung und den Link zum Vergleich der Commits, auch wenn es nicht schlechter wurde.
  - **Maßstab** ist der letzte gültige Lauf von `master` mit gleicher Größe von Servern und Datenbank und gleicher Zahl der Käufer. Ein Lauf auf einem Zweig vergleicht sich ebenfalls mit `master` und wird nie selbst Maßstab. Nach einer roten Nacht ist deren Ergebnis der neue Maßstab.
  - **Übliche Schwankung** ist der größte Abstand zwischen bestem und schlechtestem gültigen Durchgang eines Laufs, genommen aus den letzten höchstens fünf vergleichbaren Läufen. Der aktuelle zählt nicht mit.
  - Findet sich unter den letzten 30 Läufen von `master` kein vergleichbarer, steht „Noch kein Vergleich“ da, und der Lauf ist grün.
  - Lassen sich die früheren Läufe nicht innerhalb von 5 Minuten laden, ist der Lauf rot und nennt den Grund, sonst bliebe eine Verschlechterung unbemerkt. Sein Ergebnis steht und liegt trotzdem da.
  - Ein ungültiger Lauf wird nicht verglichen.

Einen einzelnen Durchgang startet auf dem eigenen Rechner der folgende Befehl.

`node scripts/last/ansturm.mjs [--kaeufer=<1 bis 5000>] [--groesse=<JSON>] [--website=<Ordner>] --ergebnisse <Ordner> [-- <k6-Befehl>]` schickt neue Käufer (ohne Angabe 1000) innerhalb von 60 Sekunden durch den Kauf ohne Anmeldung. Hermes läuft dafür im Nachbau, mit den Bremsen der Produktion und mit Mailversand an den Ersatz-Server.

`--groesse` nennt Zahl und Größe der Server und die Größe der Datenbank, etwa `{"server":{"anzahl":2,"cpu":0.5,"speicherMb":512},"datenbank":{"cpu":0.1,"speicherMb":256}}`. Ohne Angabe gilt die Größe des Nachbaus (`STANDARD_GROESSE` in `scripts/last/nachbau.mjs`). Vor den Servern steht immer ein Verteiler, ein nginx-Container, der Anfragen der Käufer und Meldungen des Ersatz-Servers reihum weitergibt und keine wiederholt (`starteVerteiler` in `scripts/last/nachbau-container.mjs`). Seine Zeitgrenzen liegen über den 60 Sekunden, die k6 wartet, damit immer der Käufer zuerst aufgibt. Die Server teilen sich wie in der Produktion eine Warteschlange in der Datenbank (`QUEUE_BACKEND=pgboss`).

Dateien unter `/_astro/` liefert der Verteiler aus einem Zwischenspeicher, so wie Cloudflare in der Produktion. Vor der Last ruft das Programm jede davon einmal ab (`scripts/last/zwischenspeicher.mjs`) und danach ein zweites Mal, um zu zählen, welche wirklich aus dem Zwischenspeicher kommen. Lässt sich eine nicht laden, ist der Lauf rot und nennt sie, bevor ein Käufer kommt. Wie lange eine Datei gilt, entscheidet allein das `Cache-Control` von Hermes: Fehlt es, erreicht jeder Aufruf Hermes. Seiten, `/api` und alle anderen Dateien erreichen Hermes immer.

Jeder Käufer lädt vor dem Kauf die Bezahlseite, danach sein Konto, jeweils mit allen Dateien der gebauten Website (`scripts/last/website-dateien.mjs`), auch mit den Skripten, die eine Seite selbst nachlädt. Die Startseite gehört nicht dazu: In der Produktion liefert sie ein eigener Dienst aus (`hermes-web` in `render.yaml`), sie belastet Hermes nicht. Dateien unter `/_astro/` lädt er einmal je Kauf, alle anderen fragt er wie ein Browser im Konto noch einmal mit `If-None-Match` nach. Auf der Bezahlseite fragt er nach einem bestehenden Abo. Antwortet Hermes dort anders als mit 401, scheitert er ebenfalls im Schritt „Website“. Bilder und Schriften des Kontos lädt er erst nach der Ankunft, sie zählen nicht zur Wartezeit. Der Ordner ist ohne Angabe `apps/web/dist`; auf dem eigenen Rechner baut ihn `PUBLIC_GATEWAY_URL=https://app.sundartha.com npm --prefix apps/web run build`, vorher einmal `npm ci --prefix apps/web`. Lädt eine Seite, ein Skript oder ein Stylesheet nicht, scheitert der Käufer im Schritt „Website“. Ein fehlendes Bild oder eine fehlende Schrift zählt nur als gescheiterter Ladevorgang.

`ergebnis.json` und die Seite des Laufs nennen die gemessene Größe, wie viele angemeldet in ihrem Konto ankamen, an welchem Schritt und aus welchem Grund die übrigen scheiterten, die Wartezeit nach dem Bezahlen (Durchschnitt und p95), die Zeit ab Beginn der Last, bis alle Angekommenen eine Rufnummer haben, die Dateien der Website je Käufer und wie viele davon der Zwischenspeicher ausliefert, die gescheiterten Ladevorgänge, die Stripe-Meldungen, die Hermes mit 429 abwies, und die Aufrufe, die der Ersatz wegen der Grenzen von Stripe abwies (`stripeGrenzen: echt`, das schaltet nur der Ansturm ein). Käufer, von denen der Lasttreiber nichts meldet, stehen als „ohne Ergebnis“ dabei. Auf die Rufnummern wartet der Lauf bis 60 Minuten nach Beginn der Last, danach auf die letzten Wiederholungen der Stripe-Meldungen. Meldet der Lasttreiber keinen einzigen Käufer, ist der Lauf rot. Kommen wenige an, endet der einzelne Durchgang trotzdem mit 0: Rot heißt bei ihm, dass die Messung selbst oder danach der Abbau gescheitert ist. Den Text und den Grund nennt auch `bericht.md` im Ergebnisordner, bei einem gescheiterten Lauf steht der Grund in der letzten Zeile. `ergebnis.json` gibt es nur, wenn auch der Abbau gelungen ist.

Darunter steht die Tabelle „Ressourcen“ der übrigen Testarten. Sie gilt vom Beginn der Last, bis der letzte Käufer angekommen oder gescheitert ist, und zählt nur volle Messtakte von 10 Sekunden. Was sich nicht messen ließ, steht als „nicht gemessen“ mit Grund da, nie als 0.

- CPU und Speicher sind Durchschnitt und Höchstwert über alle Server, in Prozent ihrer Grenze (`scripts/last/nachbau-ressourcen.mjs`).
- Ereignisschleife, wartende Datenbankzugriffe, Alter der Aufträge und Leitungsplätze melden die Server selbst wie in der Produktion über OTLP, hier an das Programm (`scripts/last/servermeldungen.mjs`). Sie melden einmal je Minute, deshalb zählt noch die erste Meldung jedes Servers nach dem letzten Käufer. Auf sie wartet das Programm höchstens 5 Minuten. Fehlt ein Server, gelten diese Werte als nicht gemessen.
- „Lasttreiber“ ist die CPU des ganzen Rechners, „Ersatz-Server“ die CPU des einen Kerns, den er nutzen kann.

Brauchte einer von beiden in einem Messtakt mehr als 80 % CPU, begrenzte der Rechner die Messung und nicht Hermes. Antwortete der Ersatz-Server in einem Messtakt nicht lesbar auf `GET /status`, lässt sich das nicht ausschließen, und der Grund nennt die Zahl dieser Messtakte. In beiden Fällen beginnt der Text mit „Ungültig: …“, der Lauf zeigt bei GitHub eine Warnung und endet trotzdem mit 0. In `ergebnis.json` stehen `gueltig`, `grund` und `ressourcen`.

### Zwei Stände vergleichen

Mit `vergleich` misst der Ablauf zwei Stände von Hermes nebeneinander und zeigt den Bericht auf der Seite des Laufs. Ohne Angaben vergleicht er die Produktion mit dem Commit des Laufs. Auf dem eigenen Rechner macht dasselbe `node scripts/last/vergleich.mjs [--alt=<Stand>] [--neu=<Stand>] [--bestand=<ohne|Stufe|Stufe:Stufe>] [--startabgleich-frist-s=<Sekunden>] --ergebnisse <Ordner> [-- <k6-Befehl>]`, mit zwei Aufbauten des Nachbaus nebeneinander.

Bei einem Zweig gilt der gepushte Stand (`origin/<Zweig>`). Noch nicht gepushte Commits misst `--neu=HEAD` oder der Commit selbst. Jede Seite rechnet auf der Hälfte der CPU-Kerne, in der zweiten von drei Runden tauschen die Seiten die Kerne. Der Rechner braucht deshalb mindestens 4 Kerne.

Mit `bestand` (`S1`, `S2` oder `S3`, ohne Angabe `S1`) beginnen beide Seiten mit demselben Abbild einer Stufe, und die meisten Kundenwege kommen von Kunden daraus. Der Kopf des Berichts nennt Stufe, Alter und Commit des Abbilds. Mit `ohne` beginnen beide Seiten mit einer leeren Datenbank.

Mit zwei Stufen (`S1:S2`, `S1:S3` oder `S2:S3`) läuft auf beiden Seiten derselbe Stand, links (Vorher) mit der ersten und rechts (Nachher) mit der zweiten Stufe. Das zeigt, wie stark die Datenmenge die Kennzahlen ändert. `S1:S2` vergleicht bei gleich vielen Anrufen je Kunde; S3 hat je Kunde nur 5 statt 50, Paare mit S3 zeigen deshalb vor allem die Wirkung von mehr Kunden. Gemessen wird `neu`, ohne Angabe der Commit des Laufs, und `alt` muss leer bleiben. Der gemessene Stand sollte nicht älter sein als die Abbilder, sonst können sich ihre Datenbankschemas unterscheiden. Ergebnisdateien und Fehlermeldungen nennen die Seiten dann nach ihrer Stufe (`runde-1-S1.json`), und rot endet der Vergleich, wenn die rechte Seite mehr Fehler hat als die linke.

- Genommen wird das neueste Artefakt `bestand-<Stufe>`, das nicht abgelaufen ist und aus einem Lauf dieses Repos auf `master` stammt. Andere zählen nicht, weil das Repo öffentlich ist und sonst ein fremder Pull Request den Bestand unterschieben könnte.
- Gibt es keines, endet der Vergleich vor dem ersten Aufbau: Zuerst muss der Ablauf „Bestand“ für diese Stufe laufen. Antwortet GitHub nicht, nennt er diesen Grund. Geladen wird mit `gh`, auf dem eigenen Rechner also mit der eigenen Anmeldung.
- Hermes gleicht seine Nummern stündlich mit ElevenLabs ab, nicht beim Start; ältere Stände tun es noch beim Start. Damit das nicht in die Messung fällt, beginnt die Last erst, wenn der Ersatz-Server auf beiden Seiten 10 Sekunden lang keine Nummernabfrage bekam (`nummernabfragen` in `GET /status`) und niemand in die Tabelle `number` schrieb. Dauert das länger als 15 Minuten, endet der Vergleich rot und nennt die Seite.

Jede Nacht um 1:23 Uhr UTC startet der Vergleich von selbst ohne Angaben, also auf dem Bestand `S1`. Rot endet er, wenn der neue Stand mehr Fehler, verlorene oder abgelehnte Anrufe hat als der alte (es zählt die Anzahl, nicht die Quote), wenn sich das nicht vergleichen lässt oder wenn der Vergleich selbst scheitert. Ist der neue Stand nur langsamer, steht das im ersten Satz des Berichts, und der Lauf bleibt grün.

### Reihe gegen Staging

`nacht` und `voll` fahren mehrere Arten nacheinander (`scripts/last/reihe.mjs`), eine einzelne Art läuft nach `kurz`. `skalieren` gehört zu keiner Reihe und startet nur, wenn es bei `was` gewählt ist. Alle messen den Commit des Laufs. `nacht` startet jede Nacht um 21:41 Uhr UTC von selbst, damit sie auch mit ausgeschöpften Fristen vor dem Nachtlauf von „staging“ fertig ist. Endet `kurz` nicht grün, startet keine weitere Art; nach jeder anderen Art geht es weiter, auch wenn sie rot ist.

Jede Art legt ihr Ergebnis als Artefakt `lasttest-<art>` ab: `ergebnis.json` mit Art, Commit und den Werten aus dem Protokoll (darunter `stand`: Server-Plan, Instanzen und Datenbank-Plan von Staging vor der Messung, und `zeitfenster`: Beginn und Ende der Messung) oder dem Grund des Abbruchs (`abbruch`), bei `stress` dazu `kapazitaetskurve.json`. Hat die Art ein Ergebnis, liegt daneben `verlauf.json` mit der Kurzfassung des Verlaufs oder dem Grund, warum er fehlt. Die Werte der Zugänge sind darin geschwärzt, weil Artefakte öffentlich sind.

`stress` steigert die Last in Stufen von 5 bis höchstens 100 Anrufe je Minute und nennt zwei Punkte (`scripts/last/engpass.mjs`):

- **Erste Grenze** (`ersteGrenze`): die erste Stufe, in der ein gemessener Wert seine Grenze reißt. Wird Hermes nur langsamer, steigt die Last weiter.
- **Versagen** (`versagen`): die erste Stufe, in der die Fehlerquote ihre Grenze reißt, ein Anruf verloren geht oder Hermes einen Anruf abweist. Danach steigt die Last nicht weiter.
- **Nicht gemessen** (`luecken`): Ein fehlender Messwert ist keine Grenze, die Stufe gilt aber auch nicht als gehalten. Fehlt die Fehlerquote oder die Zahl verlorener Anrufe, steigt die Last nicht weiter, weil offen ist, ob Anrufe scheiterten.

Danach wiederholt der Lauf die letzte Stufe als Überlast, diesmal mit Belegen je Anruf, und prüft mit 5 Anrufen je Minute, ob Hermes sich erholt. Alle drei Felder stehen in `ergebnis.json`, je mit Stufe und Gründen.

Auf der Seite jedes Jobs steht der Verlauf (`scripts/last/verlauf.mjs`): jede Kennzahl neben dem letzten Lauf derselben Art und neben Durchschnitt und Spanne der letzten fünf gültigen Läufe, dazu der Link zum Vergleich der Commits. Dazu gehören CPU und Arbeitsspeicher von Server und Datenbank (Anteil am Limit), wartende Datenbankzugriffe und die Verzögerung der Ereignisschleife. Bei `stress` kommt die höchste Stufe ohne Engpass hinzu, die übrigen Zahlen gelten dort für die erste Stufe. Was nicht gemessen wurde, steht als „–“ da und zählt nie als 0. `auffällig` heißt eine Kennzahl außerhalb der Spanne und deutlich neben dem Durchschnitt. Der Verlauf ändert die Farbe des Jobs nicht, auch nicht, wenn sich die früheren Ergebnisse nicht laden lassen.

Am Ende steht auf der Seite des Laufs eine Tabelle: je Art Urteil, Fehlerquote, verlorene Anrufe, die Route mit dem höchsten Anteil an ihrem Budget und der Link zum Job, darunter die Gründe (`scripts/last/reihe-zusammenfassung.mjs`). `grün` steht dort nur, wenn Job und Ergebnis grün sind. `abgebrochen` heißt, dass es kein Ergebnis gibt, `nicht gestartet`, dass die Reihe vorher endete. Unter „Verlauf“ steht je Art mit Ergebnis, welche Kennzahlen gegenüber den letzten Läufen auffällig oder schlechter sind, sonst das Urteil des Verlaufs oder dass er fehlt. Die Zusammenfassung ändert die Farbe des Laufs nicht.

Über dieser Tabelle stehen Server-Plan, Instanzen, Datenbank-Plan und Commit von Staging und Produktion nebeneinander (`scripts/last/umgebungsstand.mjs`), Unterschiede fett und mit „weicht ab“. Staging steht dort so, wie es bei der Messung war; hatte eine Art einen anderen Stand, steht er mit ihrem Namen dahinter. Die Produktion wird beim Schreiben der Seite nur gelesen: bei Render und mit einer Anfrage an `/healthz`. „nicht lesbar“ nennt den Grund und zählt nie als Unterschied.

Nach `nacht` steht darunter der Abgleich (`scripts/last/abgleich.mjs`): Durchschnitt und p95 des Tests neben denen der Produktion, beides aus Grafana. Je Anbieter und Vorgang gelten für die Produktion die letzten 7 Tage, je Route (Methode und Pfad) die letzten 24 Stunden. Für den Test gilt das Zeitfenster von `last`, ohne Ergebnis von `last` das von `kurz`.

- `weicht ab` heißt, dass der größere Durchschnitt mehr als das Doppelte des kleineren ist oder dass die p95 so weit auseinanderliegen. p95 ist nur aus Stufen geschätzt und zählt deshalb erst, wenn die Grenzen der Stufen das Doppelte belegen.
- `zu wenige Messungen` heißt: Die Produktion hat im Zeitraum weniger als 20. Dann stehen dort keine Zahlen. Die Zahl der Messungen nennt die Seite nie, weil sie öffentlich ist.
- `im Test nicht gemessen` heißt: Der Vorgang kam nur in der Produktion vor. Routen, die der Test nicht aufrief, stehen nicht da, weil fremde Suchprogramme in der Produktion beliebige Pfade aufrufen.
- Neue Instanzen und Neustarts zählen mit. Meldet eine Instanz länger als 5 Minuten nichts und danach wieder, zählen ihre früheren Messungen noch einmal.
- Fehlt der Abgleich der Anbieter oder der Routen, nennt ein Satz den Grund, und der andere steht trotzdem da. Urteil und Farbe des Laufs ändert er nie.

Die Reihe belegt Staging vom ersten bis zum letzten Job (Gruppe `staging-belegt`) und wartet selbst, bis es frei ist. So lange warten Deploys und der Nachtlauf von „staging“; Better Stack kann den Nachtlauf dann als ausbleibend melden. `voll` dauert rund 6 Stunden, nach den Fristen der Jobs höchstens etwa 17,5. Auch eine Freigabe für die Produktion wartet, weil sie einen grünen Lauf von „staging“ braucht: Ist sie dringend, die Reihe abbrechen, danach läuft der wartende Ablauf. Ein Vergleich, ein Ansturm und der Ablauf „Bestand“ warten nie auf Staging.

Vor dem Umstellen baut `kurz` die Datenbank `hermes_last` neu auf (`scripts/last/bestand-einspielen.mjs`), in derselben Postgres-Instanz wie die normale Datenbank von Staging. Das neueste Abbild der Stufe aus `bestand` (`S1`, `S2` oder `S3`, ohne Angabe `S1`) legt der Ablauf „Bestand“ ab. Die Last läuft nur dort, die normale Datenbank bleibt unberührt.

- Gelöscht und angelegt wird nur `hermes_last` (`scripts/last/lastdatenbank.mjs`). Nennt `STAGING_DATENBANK_URL` selbst diesen Namen, fehlt das Abbild oder passt es neben der normalen Datenbank nicht unter `GROESSE_GRENZE_BYTES` (`scripts/last/bestand-stufen.mjs`), endet `kurz` vor jeder Änderung mit dem Grund.
- Die Grenze sind 80 % von `STAGING_SPEICHER_BYTES`. Der Wert muss der Speichergröße der Datenbank im Render-Dashboard entsprechen.
- Die Rolle aus `STAGING_DATENBANK_URL` braucht das Recht, Datenbanken anzulegen (`CREATEDB`).
- Läuft Staging noch im Lastmodus, stellt `kurz` es nach diesen Prüfungen und vor dem Löschen in den Normalmodus zurück. Gelingt das nicht, bleibt `hermes_last` stehen, weil Hermes noch darin arbeitet.
- Nach dem Einspielen müssen Kunden und Anrufe genau den Zahlen in der Beschreibung des Abbilds entsprechen, sonst ist `kurz` rot und keine Last startet.
- Wird `kurz` wiederholt, baut es `hermes_last` wieder neu auf. Wird nur eine spätere Art wiederholt, bleibt `hermes_last`, wie sie ist: Für einen frischen Bestand die ganze Reihe neu starten.

Jede Art stellt Staging vor ihrer Last selbst in ihren Lastmodus (siehe „Soll je Art“). Stimmt er schon, wird nichts geändert und nicht ausgeliefert. Scheitert das Umstellen, startet keine Last, und der Grund steht als Abbruch der Art in der Zusammenfassung. Auch „Re-run failed jobs“ stellt deshalb selbst wieder um.

Am Ende stellt der Job `zurueckstellen` den Normalmodus her, auch nach einer roten Art und nach einem Abbruch von Hand. Ist er rot, steht der Grund auf der Seite des Laufs, und Staging kann noch im Lastmodus laufen. Der nächste Ablauf „staging“, der baut, stellt den Normalmodus vor dem Bauen her, spätestens der Nachtlauf. Soll es schneller gehen, den Ablauf „staging“ auf `master` von Hand starten und nicht den alten Job: Der liefert den Commit seines Laufs aus, und der kann inzwischen veraltet sein.

## Nachbau

`node scripts/last/nachbau.mjs --verzeichnis <Stand> --art vergleich --ergebnis <Datei> [--abbild <Datei>] [--ohne-cpu-grenze] [-- <k6-Befehl>]` misst einen ausgecheckten Stand von Hermes (mit installierten Abhängigkeiten) auf dem eigenen Rechner, ohne Staging. Hermes und Postgres laufen als Container in der Größe der Render-Dienste, dieser Ersatz-Server als Prozess daneben. Lasttreiber und Ersatz kommen immer aus dem Stand, in dem das Programm liegt. Es braucht Linux mit Docker und cgroup v2.

Die Einstellungen von Hermes und vom Ersatz stehen in `scripts/last/nachbau-einstellungen.mjs`, alle Schlüssel sind erfunden. Der Exit-Code sagt nur, ob gemessen wurde, nicht ob das Ergebnis gut ist.

Das Ergebnis nennt neben den Zahlen des Lasttreibers je Anruf die CPU-Zeit von Hermes und Postgres sowie Zahl und Zeit der Datenbankanweisungen von Hermes (`jeAnruf`, ohne Anruf `null`), dazu den höchsten Arbeitsspeicher von Hermes (`serverSpeicherHoechstMb`) und die zehn Anweisungen mit der größten Gesamtzeit ohne Werte (`abfragen`). Unter `ressourcen.datenbank` stehen dieselben SQL-Ablesungen wie beim Staging-Lastlauf, alle 10 Sekunden: Verbindungen, Sperren, längste offene Transaktion, tote Zeilen und Größe, dazu abgebrochene Transaktionen, Deadlocks und gescheiterte Ablesungen. Die CPU-Zeit von Postgres enthält diese Ablesungen, Zahl und Zeit der Anweisungen nicht. Alles gilt nur für diese Last (`scripts/last/nachbau-messung.mjs`).

`--abbild <Datei>` füllt die Datenbank vor dem Start von Hermes aus einem Abbild (`pg_dump --format custom` der Datenbank von Hermes). Hermes bringt das Schema danach mit seinen Migrationen auf seinen Stand, `anrufe` zählt nur die Anrufe der Last. Scheitert das Einspielen, startet Hermes nicht, und die Meldung zeigt die Fehlerzeilen von `pg_restore`. `--ohne-cpu-grenze` lässt Hermes und Postgres ohne CPU-Grenze laufen, die Speichergrenzen bleiben. Solche Messwerte sind nicht mit denen in Render-Größe vergleichbar.

Strg+C oder SIGTERM bricht ab und räumt auf (Exit-Code 130 oder 143, keine Ergebnisdatei). Startet ein Teil nicht oder fällt er während der Last aus, nennt die Meldung ihn mit seinen letzten Protokollzeilen. Die Arten `stress`, `grenzen`, `ausfall`, `aufraeumen` und `skalieren` brauchen Staging, der Nachbau lehnt sie ab.

Nur in einem vertrauenswürdigen Netz starten: Hermes und der Ersatz-Server sind während des Laufs aus dem Netz des Rechners erreichbar.

## Art `grenzen`

Die Art prüft die Grenzen je Kunde und braucht diese Werte. Die ersten drei Punkte und die Drosseln stellt `scripts/last/modus.mjs` ein (siehe „Soll je Art“), die Plätze stehen in `staging-last`:

- genau zwei Instanzen
- `MAX_CALLS_PER_HOUR`, `PER_TARGET_WINDOW_MS` und `MINUTEN_STARTER` wie in der Produktion (Wert aus `render.yaml`, sonst der Standard im Code), `MINUTEN_STARTER` als ganze Liste. Neue Kunden laufen auf dem verkauften Preis und haben den ersten Wert.
- `PER_TARGET_CALL_CAP` über 0 und unter `MAX_CALLS_PER_HOUR`, eingestellt wird 3: Das Stundenlimit greift zuerst, sonst bliebe die Zielgrenze ungeprüft.
- `ELEVENLABS_PLAETZE` und `TELNYX_PLAETZE`: abzüglich der jeweiligen Reserve mindestens `GRENZ_PLATZ_BEDARF` (Quelle: `scripts/last/arten.mjs`), sonst reiht Hermes Anrufe ein und die Grenze bleibt ungeprüft
- Servermesswerte: Am Ende liest der Lauf die längste Fristen-Runde und die versäumten Fristen aus Grafana und ist ohne sie rot
- `RATE_LIMIT_PER_MIN` und `LOGIN_RATE_LIMIT_PER_MIN` hoch (siehe „Lasttreiber“). Die Vorabprüfung vergleicht sie hier nicht; die Zusammenfassung nennt die verwendeten Werte

## Art `skalieren`

Die Art zeigt, ob Staging unter steigender Last Server dazubekommt und danach wieder auf zwei schrumpft, ohne einen Anruf zu verlieren (`scripts/last/skalieren.mjs`, alle Zahlen in `SKALIERUNG` und `SCHRUMPFEN` in `scripts/last/arten.mjs`). Nach den Prüfungen vor der Last und vor dem ersten Kunden schaltet sie bei Render das automatische Skalieren ein: zwei bis vier Server, Ziel 60 % CPU. `scripts/last/modus.mjs` schaltet es wieder aus, sobald es Staging das nächste Mal umstellt, also im Job `zurueckstellen`, vor jeder anderen Art und im Ablauf „staging“.

Sie braucht den Verbindungsverteiler auf Staging. Ist er an der Datenbank aus oder nennt `DATABASE_POOLER_URL` am Dienst nicht dieselbe Datenbank wie `DATABASE_URL`, endet schon `kurz` rot, bevor etwas umgestellt oder `hermes_last` neu gebaut ist (`scripts/last/verteiler.mjs`). Eingeschaltet wird er nach `docs/RUNBOOK-LAB-LIVE.md`, „Verbindungsverteiler einschalten“.

Die Last steigt in Stufen von 100 bis 200 Anrufen je Minute, je fünf Minuten, mit Gesprächen von 10 Sekunden, damit die Leitungsplätze reichen. Kommt in einer Stufe ein Server dazu, läuft sie noch einmal. Der Anstieg endet, wenn

- ein Anruf verloren geht oder das nicht gemessen ist,
- eine Stufe lang vier Server liefen,
- eine Stufe lang drei Server liefen und die CPU der Datenbank im Durchschnitt bei mindestens 80 % lag oder nicht gemessen ist,
- die höchste Stufe oder acht Stufen gefahren sind.

Lief irgendwann ein dritter Server, folgt die Schrumpfphase: Acht Kunden mehr, als Leitungen für ausgehende Anrufe frei sind, kommen über zwei Minuten verteilt dazu und rufen dann 20 Minuten lang immer wieder an, mit Gesprächen von 120 Sekunden. So sind alle Leitungen belegt, und einige Anrufe warten. Eingehende Anrufe, neue Kunden und Web-Besuche gibt es in dieser Phase nicht. Damit Render nicht verkleinert, bevor Anrufe warten, hält der Lauf die Zahl der Server die ersten vier Minuten über `min` fest und erlaubt danach wieder zwei. Den Zeitpunkt, zu dem ein Server endet, liest er aus dem Render-Log (`[shutdown] Signal SIGTERM`).

Rot ist der Lauf, wenn

- nie ein dritter Server lief,
- am Ende mehr als zwei Server laufen. Die CPU der Server steht dabei: Von drei auf zwei verkleinert Render bei Ziel 60 % erst, wenn drei Server höchstens 40 % brauchen. Lag sie darüber, war die Restlast zu hoch,
- beim Beenden keines Servers ein Anruf wartete oder der Zeitpunkt des Beendens fehlt,
- Render das Festhalten oder das Verkleinern ablehnt,
- Hermes während des Laufs einen Aufruf des Ersatz-Servers mit 503 beantwortete, auch wenn ein späterer Versuch gelang, oder das nicht gemessen ist. Der Grund nennt Zahl und Pfade (`fehlerVonHermes` in `GET /status`),
- ein Anruf verloren ging oder eine Stufe oder die Schrumpfphase die Fehlerquote von 0,5 % erreichte, und auch, wenn eines davon nicht gemessen ist.

Verloren ist ein angenommener Anruf, der nicht normal endet, und ein Anrufversuch, der mit 5xx, ohne Antwort oder mit unklarem Ausgang endet. Andere Serverfehler und ausgebliebene Antworten an den Ersatz-Server, 503-Antworten an Kunden, Absagen, weil alles belegt ist, und Routen über ihrem Zeitbudget stehen im Ergebnis, machen den Lauf aber nicht rot.

Der Bericht (`scripts/last/skalieren-bericht.mjs`) steht auf der Seite des Laufs und nennt außerdem

- jeden Wechsel der Serverzahl mit der Minute seit Beginn der Beobachtung,
- die Zeit, bis ein neuer Server Aufrufe bekommt, im Durchschnitt: von `createdAt` bei Render bis zu seiner ersten Antwort auf `/healthz`. Alle fünf Sekunden fragt der Lauf `/healthz` achtmal, weil Render die Anfragen verteilt. Ein Server, der nie antwortete, steht mit Namen da und zählt nicht mit,
- je Stufe und für die Schrumpfphase Anrufe je Minute, Server, CPU der Server sowie CPU und Verbindungen der Datenbank,
- die höchste Serverzahl, bei der alle Stufen ohne Wechsel unter 80 % CPU der Datenbank blieben, und die Größe der Datenbank, für die das gilt.

Die Zahl der 503-Antworten liest der Lauf erst eine Minute nach dem Ende der Last, weil der Ersatz-Server bis zu 30 Sekunden auf eine Antwort von Hermes wartet. Hat der Ersatz-Server im Lauf neu gestartet (`startkennung` in `GET /status`), gelten sie als nicht gemessen.

Danach schreibt der Job `skalieren_kommentar` denselben Bericht als Kommentar an Issue #10370 (`scripts/last/skalieren-kommentar.mjs`), auch bei Rot. Ohne Ergebnis nennt der Kommentar den Grund des Abbruchs. Startete `skalieren` nicht, gibt es keinen Kommentar.

## Art `aufraeumen`

Die Art lässt 5 % der Anfragen an die Anbieter scheitern und prüft danach in der Datenbank, ob trotzdem jeder Anruf endet und ein Ergebnis bekommt, jeder Leitungsplatz frei wird und die gebuchten Minuten stimmen. Antwortzeiten, Fehlerquote und verlorene Anrufe stehen im Ergebnis, machen den Lauf aber nicht rot.

Nach der Last sieht der Lauf jede Minute nach, höchstens 45 Minuten lang, und nur bei den Kunden dieses Laufs (`scripts/last/aufraeumen.mjs`). Rot ist er, wenn

- danach noch ein Anruf auf „laufend“ steht,
- ein Anruf beendet ist, der Kunde in `get_call_result` aber noch `result_pending: true` sähe,
- ein Kunde des Laufs noch einen Leitungsplatz belegt, obwohl der Anruf dazu nicht mehr läuft,
- die gebuchten Minuten eines Anrufs nicht zu seiner Dauer vom Abheben bis zum Ende passen (jede angefangene Minute zählt voll) oder es zu gebuchten Minuten keinen Anruf dieses Kunden gibt,
- Hermes einen Anruf nicht kennt, den der Kunde bestätigt bekam,
- ein Kunde des Laufs kein Konto hat,
- nichts geprüft wurde: kein Kunde, kein Anruf oder kein gescheiterter Auflegebefehl (`gescheiterteAuflegebefehle` in `GET /status`),
- sich die Datenbank zuletzt nicht lesen ließ oder die Fehlerquote am Ende nicht wieder auf 0 steht.

Steht fest, dass ein Ergebnis nicht möglich ist (`auswertung = 'nicht_moeglich'`), wartet der Kunde auf nichts mehr. Solche Anrufe machen den Lauf nicht rot, die Zusammenfassung nennt ihre Zahl.

Verglichen werden die Minuten je Anruf, damit sich zu viel und zu wenig nicht aufheben. Der Grund nennt je Kunde die Anrufe mit gebuchten und erwarteten Minuten und dem Unterschied. Belege aus früheren Läufen zählen nicht mit. Ein Leitungsplatz zählt auch dann, wenn er noch aus einem früheren Lauf stammt, sofern der Anruf dazu nicht mehr läuft.

Bricht jemand den Job hart ab, bleibt die Fehlerquote auf 5 stehen. Das stört keinen anderen Lauf, denn jeder stellt seine Werte selbst ein.

## Teuerste Datenbankabfragen

Jeder Staging-Lastlauf setzt die Statistik von `pg_stat_statements` in der Vorabprüfung und noch einmal direkt vor der Last zurück, nach dem Zählen des Bestands. Das Zurücksetzen läuft über die normale Staging-Datenbank, weil die Rolle nur dort das Recht dazu hat, und leert nur die Statistik von `hermes_last`. Nachher nennt er in der Zusammenfassung die 20 Abfragen mit der größten Gesamtzeit (`scripts/last/abfragen.mjs`). Werte und Kommentare sind aus den Texten entfernt; von Verwaltungsbefehlen steht nur das erste Wort da. Dafür braucht `STAGING_DATENBANK_URL` dieselbe Rolle wie `DATABASE_URL` am Dienst `hermes-staging`.

Lässt sich nicht messen, startet der Lauf nicht:

| Grund | Was zu tun ist |
|---|---|
| `abfragen_leserecht_fehlt` | Die Rolle des Secrets sieht die Texte von Hermes nicht. Das Secret auf die Rolle umstellen, mit der Hermes verbunden ist, und prüfen, dass Hermes läuft. |
| `abfragen_erweiterung_fehlt` | Auf der Staging-Datenbank `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;` ausführen. Scheitert das, bietet die Datenbank die Erweiterung nicht an oder lädt sie nicht vor; dann an Render wenden. |
| `abfragen_ruecksetzrecht_fehlt` | Render bitten, in der normalen Staging-Datenbank `GRANT EXECUTE ON FUNCTION pg_stat_statements_reset TO <rolle>;` auszuführen. In `hermes_last` ginge das Recht mit der nächsten Reihe verloren. |

Scheitert erst das Lesen nach dem Lauf, steht `Datenbankabfragen nicht gemessen: <grund>` da, und der Lauf behält seine Farbe.

## Bestand anlegen

Der Workflow `bestand` (`.github/workflows/bestand.yml`) legt Testkunden samt Anrufverlauf über die echten Wege von Hermes an, im Nachbau auf dem GitHub-Rechner. Die Stufe wählt die Eingabe `bestand`. Stufen, Anrufe je Kunde, Gesprächsdauer, Gleichzeitigkeit und Größengrenze stehen in `scripts/last/bestand-stufen.mjs`; Testkunden tragen die E-Mail `k6-bestand-<laufende Nummer>@last.invalid` (Quelle: `bestandEmail` in `scripts/last/kundenweg.js`).

`node scripts/last/bestand-nachbau.mjs --stufe <Stufe> --ziel <Ordner> [--teil <Nummer> --vorher <Ordner>] [--nacharbeit-frist-s <Sekunden>] [-- <k6-Befehl>]` legt einen Teil der Stufe in einem frischen Nachbau ohne CPU-Grenze an und schreibt `bestand.dump` und `beschreibung.json` (Stufe, Kunden, Anrufe, Commit, neueste Migration, Zeitpunkt, `groesseBytes` für das komprimierte Abbild, `datenbankBytes` für die Datenbank beim Ablegen) in den Ordner. Der Workflow hängt den fertigen Bestand 90 Tage lang als Artefakt `bestand-<Stufe>` an den Lauf, S1 jeden Sonntag von selbst, S2 und S3 nur auf Handstart. Er braucht kein Geheimnis und belegt Staging nicht. Eine Datenbankadresse nimmt das Programm nicht an, deshalb enthält ein Abbild nur erfundene Daten.

- Ein Job auf GitHub läuft höchstens 6 Stunden. S1 passt in einen Teil, S2 und S3 entstehen in mehreren nacheinander (`teileVon` in `scripts/last/bestand-stufen.mjs`, `--teile` gibt sie samt Artefaktnamen aus). Jeder Teil ab Nummer 1 spielt das Abbild des vorigen aus dem Ordner `--vorher` ein, zählt es nach und legt seine eigenen Kunden dazu. Zwischenstände heißen `bestand-<Stufe>-teil-<Nummer>` und bleiben 3 Tage. Scheitert ein Teil, startet kein weiterer, und `bestand-<Stufe>` entsteht nicht. „Re-run failed jobs“ setzt beim gescheiterten Teil fort, solange der Zwischenstand davor noch da ist.
- Ein Abbild ist immer vollständig: Fehlt ein Kunde oder ein Anruf, endet das Programm rot, nennt Ist und Soll und legt nichts ab.
- Ein Abbild enthält keine offene Arbeit: Nach der Last wartet das Programm, bis jeder Anruf beendet, ausgewertet, aufgelegt und mit Kostenbeleg versehen und jede freigegebene Kundenmail verschickt ist. Sonst würde jeder Lasttest auf dem Abbild dieses Nachholen mitmessen, und das Ergebnis hinge vom Alter des Abbilds ab.
- Nur hier verschickt Hermes im Nachbau Mails, und zwar an den Ersatz-Server. Im Vergleich hat es keinen Mailzugang: Ein Stand, der `BREVO_API_BASE` nicht kennt, würde sonst beim echten Anbieter anfragen.
- Alle Anrufe sind ausgehend.

## ElevenLabs wählt (`POST /v1/convai/sip-trunk/outbound-call`)

Der Ersatz antwortet sofort mit `conversation_id` und spielt den Anruf danach durch (`scripts/ersatz/elevenlabs-waehlt.mjs`): `call.initiated`, `call.answered`, nach dem Gespräch `call.hangup` und `call.cost`, signiert an `/voice/vorspann` ohne `callId`. Alle nennen `connection_id` (`TELNYX_SIP_TRUNK_CONNECTION_ID`), die ersten drei auch `from` und `to`. Es gibt nur eine Leitung (`cc_callee_…`). Für sie gelten Auflegen, Abfrage, Kosten, Gesprächsdauer und Rückfrage wie unten beschrieben. Eine unbekannte `agent_phone_number_id` ergibt `404`, ein fehlendes `to_number` `422`.

**Nach einem Neustart** kennt der Ersatz keine Registrierung mehr. Vor jedem Anruf fragt Hermes aber die Absendernummer ab und startet ohne Ausgang nicht. Deshalb steht die Rufnummer in der vergebenen Kennung (`phnum_<uuid>_<ziffern>`), und der Ersatz stellt daraus die Nummer samt Ausgang wieder her. Ein Datenbank-Abbild mit älteren Kennungen (`phnum_<uuid>`) taugt für diesen Weg nicht, der Bestand muss dann neu angelegt werden.

## Auflegen (`POST /v2/calls/{call_control_id}/actions/hangup`)

Entschieden wird je Leitung (`cc_callee_…`, `cc_el_…`):

| Leitung | Antwort |
|---|---|
| läuft | `200`, `result: "ok"`, danach `call.hangup` |
| schon beendet | `422`, Code `90018` „Call has already ended“ |
| unbekannt oder nie gewählt | `422`, Code `90015` „Invalid Call Control ID“ |

Codes und Titel stammen aus der Fehlerliste von Telnyx (https://developers.telnyx.com/data/api-errors.json). `422` ist der einzige Fehlerstatus, den die feste Telnyx-Beschreibung für diesen Weg nennt. Läuft keine Leitung eines Anrufs mehr, vergisst der Ersatz ihn nach 10 Minuten, nach einem Neustart sofort alle. Danach gelten die Leitungen als unbekannt.

## Leitung abfragen

`GET /v2/calls/{call_control_id}` (ausgehend):

| Leitung | Antwort |
|---|---|
| gewählt, noch nicht abgehoben | `200`, `is_alive: false`, ohne `end_time` |
| abgehoben | `200`, `is_alive: true`, ohne `end_time` |
| aufgelegt | `200`, `is_alive: false`, `end_time` in ISO 8601 |
| unbekannt oder nie gewählt | `422`, Code `90015` |

`GET /v2/texml/Accounts/{account_sid}/Calls/{call_sid}` (eingehend):

| Anruf | Antwort |
|---|---|
| läuft | `200`, `status: "in-progress"`, ohne `end_time` |
| beendet | `200`, `status: "completed"`, `end_time` wie `Thu, 15 Jun 2023 09:56:45 +0000` |
| unbekannt | `404` mit `errors[].detail` |

Der Stand gilt schon, wenn die zugehörige Meldung bei Hermes eintrifft. Beendete Anrufe vergisst der Ersatz wie unter „Auflegen“.

## Kosten

Nach dem Ende meldet der Ersatz die Kosten wie Telnyx mit eingeschaltetem „Enable Call Cost“. Form und Beträge sind auf Staging gemessen (#9956):

| Anruf | Meldung |
|---|---|
| ausgehend | je Leitung nach `call.hangup` ein `call.cost` an deren Adresse: `cc_callee_…` 0.0421 USD, `cc_el_…` 0.0012 USD |
| eingehend | nach dem Endstatus ein Formular an `/voice/status` mit `CallbackSource=call-cost-events` und je Leitung einem `CallCost[<Kennung>]`: Anrufer 0.0052, ElevenLabs 0.0014. Kam keine Leitung zu ElevenLabs zustande, steht nur der erste Betrag darin |

Die Beträge sind fest und hängen nicht von der Dauer ab. Telnyx meldet rund eine Sekunde nach dem Auflegen, der Ersatz sofort nach der Ende-Meldung.

## Fertiges Gespräch

Endet ein Gespräch, ein- oder ausgehend, schickt der Ersatz es wie ElevenLabs als `post_call_transcription` an `/webhooks/elevenlabs/meldungen` (`scripts/ersatz/elevenlabs-meldung.mjs`), signiert mit `ELEVENLABS_WEBHOOK_SECRET`. `data` hat denselben Inhalt wie `GET /v1/convai/conversations/{conversation_id}` mit Schlüssel. ElevenLabs meldet erst nach einigen Sekunden, der Ersatz, sobald Hermes die Ende-Meldung des Anrufs angenommen hat oder deren Versuche verbraucht sind. Ein `503` auf diese Meldung ist damit nicht normal.

## Preisliste

`GET /v2/tariffs` verlangt den Schlüssel und nennt unter `data.global_conversational.tariff_link` die Adresse `/telnyx/preisliste.csv` am Ersatz selbst (`ERSATZ_ADRESSE`). Diese Datei gibt es ohne Schlüssel. Sie enthält wenige Zeilen der echten Liste, siehe `scripts/ersatz/telnyx-preisliste.mjs`.

## Erneute Zustellung

Beantwortet Hermes ein Ereignis an `/voice/vorspann` oder eine Meldung an `/voice/status` (Endstatus, Kosten) mit einem Status ab `500` oder gar nicht (Verbindungsfehler, Zeitüberschreitung), stellt der Ersatz denselben Körper mit neuem Zeitstempel und neuer Signatur erneut zu. Anzahl und Pause: `stelleZu` in `scripts/ersatz/hilfe.mjs`. Andere Status und TeXML-Abrufe wie `/voice/incoming` wiederholt er nicht. Nimmt Hermes die Ende-Meldung nie an, schickt er die Kosten trotzdem. Telnyx dokumentiert Anzahl und Abstände nicht, die Werte sind also gewählt, nicht gemessen.

Für ein fertiges Gespräch gilt dasselbe, nur mit mehr Versuchen (`ZUSTELLUNGEN_HOECHSTENS` in `scripts/ersatz/elevenlabs-meldung.mjs`), weil Hermes es mit `503` ablehnt, solange der Anruf bei ihm noch läuft. ElevenLabs wartet zwischen den Versuchen länger (30 s, 2, 8 und 30 min).

## `POST /ersatz/einstellungen`

Ändert mit `Authorization: Bearer <ERSATZ_ZUGANG>` die wirksamen Werte im laufenden Betrieb: `fehlerquote`, `rueckfrageAnteil`, `gespraechMs`, `wartezeiten`, `stripeGrenzen` und `mitschrift`, einzeln oder zusammen. Sie gelten sofort für alle folgenden Anfragen und bis zum nächsten Neustart; ein laufendes Gespräch behält seine Dauer. Nach jedem Start gelten feste Werte: keine erfundenen Fehler, keine Rückfragen, 50 Sekunden Gesprächsdauer, keine Wartezeiten, keine Grenzen von Stripe, keine Mitschrift (`STARTWERTE` in `scripts/ersatz/einstellungen.mjs`). Die Antwort nennt alle wirksamen Werte. Jedes angenommene Setzen beginnt `gescheiterteAuflegebefehle` in `GET /status` wieder bei 0, auch wenn sich kein Wert ändert. Ist ein Feld ungültig oder unbekannt oder fehlt jedes Feld: `400`, und nichts ändert sich. Grenzen: `scripts/ersatz/einstellungen.mjs`.

`wartezeiten` ist `aus` oder `echt`. Mit `echt` antwortet jeder Weg eines Anbieters so langsam wie in der Produktion, auch mit einem erfundenen Fehler. Median, p95 und Quelle je Anbieter und Weg stehen in `scripts/ersatz/wartezeiten.mjs`, gezogen wird daraus mit Streuung (logarithmische Normalverteilung, `verzoegerung.mjs`). Jeder Anbieter hat seine eigene, immer gleiche Folge; jedes Setzen von `wartezeiten` beginnt sie von vorn. Die Sprachausgabe schickt das erste Tonstück sofort und den Rest nach der Wartezeit, weil die Produktion die Zeit bis zum vollständigen Ton misst und Hermes ohne frühes erstes Stück abbricht. `/status` und Wege unter `/ersatz/` warten nie.

`stripeGrenzen` ist `aus` oder `echt`. Mit `echt` nimmt der Ersatz wie [Stripe im Live-Betrieb](https://docs.stripe.com/rate-limits) je Sekunde höchstens 25 Aufrufe derselben Art und 100 insgesamt an. Eine Art ist Methode und Weg ohne Kennung: Zwei verschiedene Kassen zu lesen zählt zusammen, Lesen und Ändern getrennt. Jeder weitere Aufruf bekommt `429` mit `Stripe-Rate-Limited-Reason: endpoint-rate` oder `global-rate` und ändert nichts. Wege unter `/ersatz/` zählen nicht mit.

`mitschrift` ist `aus` oder `an`. Mit `an` hebt der Ersatz jede Anfrage an einen Anbieter auf, `aus` leert die Mitschrift. Im Lasttest bleibt sie aus, sonst wüchse der Speicher mit der Last. Kein Lastlauf schaltet sie aus: Wer sie an einem gemeinsamen Ersatz von Hand einschaltet, schaltet sie danach wieder aus.

## In gewöhnlichen Tests

`starteNachbau(t)` aus `test/gemeinsam/nachbau.js` startet einen eigenen Ersatz mit eingeschalteter Mitschrift. `umgebungFuerHermes` enthält die Adressen aller Anbieter und die Schlüssel für Hermes. Bestellungen und Mitschrift gehören dieser einen Instanz, gleichzeitige Tests sehen voneinander nichts.

**Wo er startet:** in einem einzelnen Test mit dessen `t`. Für die ganze Datei auf oberster Ebene, mit `await starteNachbau({ after })` und `after` aus `node:test`, vor `before` und den Tests. Nie innerhalb von `before`: Ein dort angemeldetes `after` läuft gleich nach dem `before`, und der Ersatz ist vor dem ersten Test beendet.

**Anrufe:** `HERMES_ADRESSE` ist hier leer, der Test steuert den Anruf selbst. Der Ersatz nimmt Wahl und Auflegen an, meldet Hermes aber nichts und beendet keinen Anruf von sich aus. Abheben, Ende der Ansage und Auflegen meldet der Test an Hermes. Davon erfährt der Ersatz nichts: Soll Hermes eine Leitung als abgehoben sehen, bestellt der Test `GET /v2/calls/{call_control_id}` mit `is_alive: true`.

**Verbindungen:** Eine ruhende Verbindung hält der Ersatz eine Stunde offen, auch im Lasttest. Mit dem Standard von Node (5 Sekunden) träfe die nächste Anfrage eines lange beschäftigten Testprozesses auf eine getrennte Verbindung (`ECONNRESET`).

Alle drei Wege verlangen `Authorization: Bearer <ERSATZ_ZUGANG>`. `pfad` ist eine Vorlage aus `GET /ersatz/pfade` oder ein konkreter Pfad dazu, ohne Abfrage (`?…`). Ein konkreter Pfad steht so da, wie Hermes ihn sendet, also kodiert: `conv%3Aa` statt `conv:a`. Einen Weg, den kein Anbieter im Ersatz hat, lehnen Bestellen und Nachlesen mit `400` ab.

### `POST /ersatz/bestellungen`

Bestellt mit `{"methode", "pfad", "status", "inhalt", "anzahl"}` die nächste Antwort eines Weges oder mit `{"methode", "pfad", "ausbleibt": true, "anzahl"}`, dass sie ausbleibt. Antwortet mit `{"id"}`.

| Angabe | Bedeutung |
|---|---|
| `status` | 200 bis 599; Pflicht, außer mit `ausbleibt` |
| `inhalt` | Text, der unverändert als `application/json` hinausgeht; ohne Angabe leer |
| `ausbleibt` | `true`: Der Ersatz nimmt die Anfrage an und schweigt, bis die Bestellung zurückgenommen wird oder der Anrufer abbricht; nur ohne `status` und `inhalt` |
| `anzahl` | für wie viele Anfragen sie gilt: ab 1 oder `"alle"`; ohne Angabe 1 |
| `wirkt` | `"sofort"`: Der Ersatz führt den Auftrag aus, obwohl der Anrufer nur `status` und `inhalt` oder gar nichts bekommt. `"beim_zuruecknehmen"`, nur mit `ausbleibt`: Er führt ihn erst aus, wenn die Bestellung zurückgenommen wird, auch wenn der Anrufer schon abgebrochen hat. Ohne Angabe wird der Auftrag bei bestelltem `status` nie ausgeführt |
| `feld` | Name eines Formularfelds, etwa `metadata[kasse]`: Die Bestellung gilt nur für Anfragen, deren Formularkörper es enthält, andere verbrauchen sie nicht |
| `enthaelt` | nicht leerer Text, etwa die Adresse eines Empfängers: Die Bestellung gilt nur für Anfragen, deren Körper ihn enthält, andere verbrauchen sie nicht |

Mehrere Bestellungen für einen Weg gelten der Reihe nach, danach antwortet der Ersatz wieder wie gewohnt. Eine Bestellung geht vor `fehlerquote` und `wartezeiten`. Eine Anfrage mit falschem Schlüssel bekommt weiter `401` und verbraucht keine Bestellung. Eine ungültige oder unbekannte Angabe ergibt `400`.

### `DELETE /ersatz/bestellungen/{id}`

Nimmt eine Bestellung zurück, im Test mit `nimmZurueck(id)`. Danach gilt sofort die nächste passende, sonst das gewohnte Verhalten. Anfragen, die wegen `ausbleibt` noch warten, beantwortet der Ersatz dann in der Reihenfolge ihres Eingangs, als kämen sie gerade an. Mit `wirkt` bekommen sie stattdessen die Antwort der einen Ausführung, auch wenn für den Weg noch eine Bestellung wartet. Das geht auch, wenn die Bestellung schon verbraucht ist. Unbekannte oder schon zurückgenommene Kennung: `404`.

### `GET /ersatz/anfragen`

Liefert mit `?methode=…&pfad=…` die Anfragen an einen Weg in der Reihenfolge des Eingangs, ohne Abfrage alle. Jede hat `methode`, `pfad`, `abfrage`, `kopf` (Namen klein geschrieben) und `inhalt` (Text). `abfrage` ist der Text hinter dem `?`, so wie er ankam, ohne Abfrage leer; einzelne Werte liest ein Test mit `new URLSearchParams(abfrage).getAll("expand[]")`. `inhalt` ist `null`, wenn der Ersatz die Anfrage mit `401`, `413` oder `501` abgelehnt hat, ohne sie ganz zu lesen. Anfragen an `/status` und `/ersatz/…` stehen nie darin. Ist die Mitschrift aus: `409`.

Mit `mindestens=<n>` (ganze Zahl ab 1, sonst `400`) kommt die Antwort erst, wenn so viele passende Anfragen da sind. Im Test wartet so `warteAufAnfragen(t, weg, mindestens)`. Eine eigene Frist gibt es nicht, das Warten endet mit dem Test (`t.signal`). Schaltet jemand die Mitschrift währenddessen aus, bekommt der Wartende `409`.

## `POST /ersatz/gespraechsdauer`

Legt mit `{"nummer", "dauerMs"}` und `Authorization: Bearer <ERSATZ_ZUGANG>` fest, wie lange das nächste Gespräch mit dieser Rufnummer dauert (ausgehend `to`, eingehend `from`), ohne Streuung. Die Angabe gilt für einen Anruf, auch wenn er scheitert, und verfällt ohne Anruf nach 10 Minuten. Eine neue Meldung ersetzt die alte. Ungültige Werte: `400`; zu viele offene Angaben: `429`. Grenzen: `scripts/ersatz/einstellungen.mjs` und `hilfe.mjs`.

## `POST /ersatz/kasse-bezahlen`

Eine Kasse auf der eigenen Seite (`ui_mode=elements`) bleibt offen, weil im echten Betrieb der Browser gegen Stripe bezahlt. Diesen Schritt ersetzt `{"kasse", "email", "name"}` mit `Authorization: Bearer <ERSATZ_ZUGANG>`; `kasse` ist die Kennung aus der Antwort von `checkout-session`. Hat die Kasse noch keinen Kunden, legt der Ersatz ihn an (`email` Pflicht), dann Abo und Meldungen an Hermes. `name` ist der Name auf der Karte, das freiwillige Feld `individual_name` der Name aus dem Namensfeld der Kasse; beide stehen unter `customer_details` der Sitzung, ohne Angabe steht dort `null`. Das freiwillige Feld `address` ist die Rechnungsadresse mit Stripes Feldnamen, etwa `{"country": "CA"}`: Sie steht an diesem neuen Kunden und unter `customer_details` der Sitzung, ohne Angabe steht dort `null`. Bei einem bekannten Kunden ersetzt sie seine gespeicherte Adresse, wenn die Kasse mit `customer_update[address]=auto` geöffnet wurde, wie Hermes es immer tut. Ohne Angabe oder ohne dieses Feld bleibt seine Adresse, wie sie war. Die Antwort ist die bezahlte Sitzung samt `return_url`. Unbekannte oder nicht offene Kasse: `400`. Eine Sitzung ohne `ui_mode=elements`, also eine Bezahlseite bei Stripe, lehnt der Ersatz schon beim Anlegen mit `400` ab. So kauft auch jeder neue Kunde im Lasttest: `checkout-session`, `checkout-bereit`, dieser Schritt, `return` (Quelle: `bezahleKasse` in `scripts/last/kundenweg.js`).

Nach dem Bezahlen meldet der Ersatz Hermes wie Stripe drei Ereignisse mit demselben Kunden: `checkout.session.completed`, `customer.subscription.created` und `invoice.paid`. Alle drei stehen auch in `GET /v1/events`.

Jeder Zustellversuch einer Meldung trägt in `X-Forwarded-For` die nächste der [Webhook-Adressen, die Stripe veröffentlicht](https://stripe.com/files/ips/ips_webhooks.txt). Sonst träfe die Bremse je Absenderadresse alle Meldungen gemeinsam, was es im echten Betrieb nicht gibt.

## `POST /ersatz/stripe-bestand`

Legt mit `Authorization: Bearer <ERSATZ_ZUGANG>` fest, was es bei Stripe schon gibt: `{"preise", "zahlungsmittel", "einrichtungen", "kunden", "abos", "zeitplaene", "rechnungen", "wechselvorschauen", "zahlungsausgaenge"}`, jede Angabe eine Liste, mindestens eine ist nötig. Ein Eintrag hat Stripes Feldnamen und immer eine `id`; übrige Pflichtfelder ergänzt der Ersatz. Auf andere Einträge verweist er mit ihrer Kennung, auch beim `price` im Abo-Posten. Einen Preis, den niemand angelegt hat, behandelt der Ersatz wie im Lasttest als einen der drei Tarife. Ein Abo merkt sich den Preis beim Anlegen, ein später ersetzter Preis ändert es nicht. Dieselbe Kennung noch einmal ersetzt den Eintrag. Ein Abo braucht mindestens einen Posten mit `price`, `current_period_start` und `current_period_end`, ein Zeitplan mindestens eine Phase mit Posten samt `price`. Unbekannte Liste, Eintrag ohne `id` oder unvollständiger Eintrag: `400`, voller Speicher: `429`; in allen Fällen ist nichts angelegt. Im Test: `legeStripeBestandAn(bestand)`, ein Beispiel ist `starterBestand` in `test/gemeinsam/stripe-bestand.js`.

Der Lasttest braucht den Weg nicht, dort entstehen Kunden und Abos beim Kauf. Für beide gilt:

- **Abos** nennen Kunde, Zahlungsmittel, Zeitplan und letzte Rechnung als Kennung. Mit `expand[]` zeigt der Ersatz sie ganz; eine Kennung, die er nicht kennt, bleibt stehen. Ein Feld, das sich nicht aufklappen lässt: `400`. Die Liste lässt beendete Abos weg, außer mit `status=all` oder `status=canceled`.
- **Die Liste der Kassen** (`GET /v1/checkout/sessions`) nennt das Abo als Kennung und zeigt es mit `expand[]=data.subscription` ganz, seine Felder ebenso, etwa mit `expand[]=data.subscription.customer`. Eine offene Kasse hat noch keines.
- **Ein Abo ändern** (`POST /v1/subscriptions/{id}`) kann kündigen, zurücknehmen, ein Zahlungsmittel hinterlegen und Merkmale setzen. `cancel_at_period_end=true` beendet es mit der laufenden Periode, `false` hebt nur diese Kündigung auf, ein leeres `cancel_at` jedes Ende. `metadata[…]` ergänzt, ein leerer Wert löscht. `default_payment_method` geht auch, wenn ein Zeitplan am Abo hängt oder ein Tarifwechsel wartet; der Zeitplan bleibt, wie er war. `400` ohne Änderung gibt es bei einem Zahlungsmittel, das nicht dem Kunden des Abos gehört (`customer`), bei einer Kündigung, solange ein Zeitplan am Abo hängt, bei einem beendeten Abo (nur Merkmale gehen noch), bei beiden Kündigungsarten zugleich, einem neuen festen Enddatum oder einem anderen Feld. Jede Änderung an einem zum Periodenende gekündigten Abo setzt `canceled_at` auf jetzt, wie bei Stripe.
- **Ein Zahlungsmittel einrichten** (`POST /v1/setup_intents` mit `customer`, `usage` und `automatic_payment_methods[enabled]`) legt eine Einrichtung an, die auf ein Zahlungsmittel wartet. Unbekannter Kunde oder anderes Feld: `400`. Die Eingabe im Browser ersetzt Stripes eigener Weg `POST /v1/setup_intents/{id}/confirm` mit `payment_method`: Die Einrichtung ist `succeeded`, das Zahlungsmittel gehört ihrem Kunden. `400` ohne Änderung gibt es, wenn die Einrichtung nicht mehr wartet, es das Zahlungsmittel nicht gibt oder es einem anderen Kunden gehört. Unbekannte Einrichtung: `404`. Im Test: `gibZahlungsmittelEin({ clientSecret, zahlungsmittel })`.
- **Den Tarif wechseln** (derselbe Weg mit `items[0][id]` und `items[0][price]`) geht nur mit `billing_cycle_anchor=now`, `proration_behavior=none` und `payment_behavior=pending_if_incomplete`. Ein Abzug kommt als `add_invoice_items[0]` dazu, mit negativem `price_data[unit_amount]`, Währung, Steuerverhalten, Produkt und `discountable`; fehlt eine Angabe davon, ist der Betrag nicht negativ, das Steuerverhalten nicht `inclusive`, `discountable` nicht `false` oder `quantity` nicht `1`: `400`. Der Ersatz stellt eine Rechnung wie in der Vorschau unten. Das freiwillige Feld `zahlung` dort legt fest, wie die Zahlung ausgeht: `gelingt` (Standard), `abgelehnt`, `freigabe`, `laeuft` oder einer der drei Ausgänge mit Klarna (siehe „Eine Zahlung bestätigen“). Gelingt sie, gilt der neue Preis am selben Posten, und ein neuer Monat beginnt jetzt; ein zum Periodenende gekündigtes Abo endet dann mit diesem. Sonst bleibt der alte, die Rechnung ist offen und der Wechsel wartet in `pending_update`. Ein neuer Wechsel storniert die offene Rechnung des wartenden, außer deren Zahlung läuft noch (`400`). `400` ohne Änderung gibt es auch bei den Gründen der Vorschau unten, einem beendeten Abo und jedem weiteren Feld, auch einem Merkmal. Ein Zeitplan am Abo hindert nicht.
- **Eine Rechnung lesen** (`GET /v1/invoices/{id}`) zeigt ihre Zahlungen nur mit `expand[]=payments`, die Zahlung selbst mit `expand[]=payments.data.payment.payment_intent`.
- **Einen Zeitplan anlegen** (`POST /v1/subscription_schedules`) geht nur mit `from_subscription`. Er hat eine Phase zum laufenden Preis, vom Beginn der Periode bis zu ihrem Ende oder bis zum gekündigten Datum. Eine Kündigung am Abo bleibt stehen. Hängt schon ein Zeitplan am Abo, ist es beendet oder ist ein weiteres Feld dabei: `400`.
- **Phasen setzen** (`POST /v1/subscription_schedules/{id}`) ersetzt alle Phasen, die erste ist die laufende. Jede hat einen Posten und entweder `end_date` oder `duration` in Kalendermonaten; ohne `start_date` schließt sie an die vorige an. Folgt der laufenden Phase eine weitere, ist eine Kündigung am Abo aufgehoben. `400` ohne Änderung gibt es bei einem verschobenen Beginn, einer Lücke, einer Phase ohne Preis, einem gelösten Zeitplan, einem anderen Feld (auch Rabatten) und wenn `proration_behavior` oben oder an einer Folgephase nicht `none` ist.
- **Einen Zeitplan lösen** (`POST /v1/subscription_schedules/{id}/release`) nimmt ihn vom Abo. Ein zweites Mal: `400`.
- **Eine Rechnung stornieren** (`POST /v1/invoices/{id}/void`) geht nur, solange sie offen ist und ihre Zahlung nicht läuft, sonst `400`. Ihre Zahlung ist damit abgebrochen. Ist sie die letzte Rechnung des Abos, wartet dort danach kein Tarifwechsel mehr.
- **Eine Rechnung bezahlen** (`POST /v1/invoices/{id}/pay` mit `payment_method` und `off_session`) geht so aus, wie es `zahlungsausgaenge` vorgibt: `{"id": <Rechnung oder Zahlungsmittel>, "zahlung"}` mit `gelingt` (Standard), `abgelehnt`, `freigabe`, `laeuft` oder einem der drei Ausgänge mit Klarna (nächster Punkt). Gelingt es, ist die Rechnung bezahlt; war sie die letzte des Abos und stand es auf `past_due` oder `unpaid`, ist es wieder `active`. Bei `laeuft` bleibt sie mit `200` offen. Sonst kommt `402` mit der ganzen Zahlung in `error.payment_intent` und dem `code` `card_declined` oder `invoice_payment_intent_requires_action`; ohne `off_session=false` gilt der Kunde als nicht da, dann wird aus der Freigabe die Ablehnung `authentication_required`. Ein neuer Versuch benutzt dieselbe Zahlung. `400` ohne Zahlung gibt es, wenn die Rechnung nicht offen ist, ihre Zahlung läuft, das Zahlungsmittel nicht ihrem Kunden gehört oder ein anderes Feld dabei ist. Unbekannte Rechnung: `404`.
- **Eine Zahlung bestätigen** (`POST /v1/payment_intents/{id}/confirm` mit `return_url` und freiwillig `payment_method`) braucht Klarna, weil die Zahlungsart den Kunden weiterleiten kann. Beim Bezahlen einer Rechnung und beim Tarifwechsel lässt sich `return_url` nicht nennen: Mit dem Ausgang `klarna`, `klarna_freigabe` oder `klarna_abgelehnt` antwortet das Bezahlen deshalb mit `400` und dem `code` `payment_intent_redirect_confirmation_without_return_url`, der Tarifwechsel mit `200`, und die Zahlung steht auf `requires_confirmation` (am 30.12.2026 in Stripes Sandbox so gesehen). Bestätigt gelingt sie bei `klarna`, bei `klarna_freigabe` wartet sie mit `next_action.redirect_to_url` auf den Kunden, bei `klarna_abgelehnt` kommt `402`; Freigabe und Ablehnung sind nach Stripes Beschreibung gebaut, nicht in der Sandbox gesehen. `400` ohne Änderung gibt es ohne `return_url`, bei einem anderen Zahlungsmittel oder Feld und bei einer Zahlung, die nicht auf eine Bestätigung wartet. Unbekannte Zahlung: `404`.
- **Eine einmalige Rechnung stellen** geht in drei Schritten: `POST /v1/invoices` legt einen Entwurf für einen Kunden an, nur mit `collection_method=charge_automatically`, `auto_advance=false` und `pending_invoice_items_behavior=exclude`. `POST /v1/invoiceitems` mit `customer`, `invoice` und `pricing[price]` setzt einen Preis darauf, er gilt als Endpreis inklusive Steuer. `POST /v1/invoices/{id}/finalize` schließt sie ab: Sie ist offen und hat eine Zahlung, die auf ein Zahlungsmittel wartet. Einen Entwurf zu bezahlen oder zu stornieren oder eine abgeschlossene Rechnung zu ändern ergibt `400`, ebenso ein anderes Feld.
- **Rechnungen** filtert die Liste nach `customer`, `subscription` und `status`, die neueste steht vorn. Die Rechnung eines Kaufs steht nur in der Meldung `invoice.paid`, nicht in der Liste.
- **Die nächste Rechnung** (`create_preview`) rechnet der Ersatz aus dem Preis, mit `automatic_tax` kommen 19 % Steuer dazu. Mit `schedule` gilt der Preis der Phase, die nach der laufenden Periode dran ist. Rechnungszeilen nennt er nicht. `400` gibt es für ein Abo in der Testphase ohne Zahlungsmittel am Abo oder beim Kunden, wenn `trial_settings[end_behavior][missing_payment_method]` auf `pause` oder `cancel` steht: `pause` am 31.12.2026 bei Stripe so gesehen, `cancel` aus der Bedeutung der Einstellung hergeleitet.
- **Die Vorschau eines Tarifwechsels** (`create_preview` mit `subscription_details`) braucht einen Eintrag in `wechselvorschauen`: `{"id": <Abo>, "price": <Zielpreis>}`, höchstens einen je Abo. Den Betrag rechnet der Ersatz aus dem Preis und dem Abzug (`invoice_items[0]`), außer der Eintrag gibt `total` oder `amount_due` vor. Die Rechnung hat eine Zeile für den vollen neuen Monat ab jetzt und, wenn es einen Abzug gibt, eine zweite dafür; zusammen ergeben sie `total`. `400` gibt es, wenn für den Preis nichts vorgegeben ist, der Posten nicht zum Abo gehört, der Abzug unvollständig, nicht negativ, nicht `inclusive` oder rabattfähig ist, `billing_cycle_anchor` nicht `now` oder `proration_behavior` nicht `none` ist.
- **`Idempotency-Key`** wirkt an jedem `POST` unter `/v1/`: Dieselbe Anfrage mit demselben Schlüssel bekommt die erste Antwort noch einmal und wird nicht erneut ausgeführt, auch wenn die erste Antwort verloren ging. Eine andere Anfrage mit demselben Schlüssel: `400` mit `idempotency_error`. Eine abgelehnte Anfrage merkt sich der Ersatz nicht.

## `POST /ersatz/stripe-monatswechsel`

Lässt mit `Authorization: Bearer <ERSATZ_ZUGANG>` für ein Abo den nächsten Monat beginnen: `{"abo": <Kennung>, "jetzt": <Sekunden>}`. Jeder Aufruf ist genau ein Monat und antwortet mit dem Abo danach.

- **Gekündigtes Abo:** Es ist beendet.
- **Ohne Zeitplan:** Derselbe Preis läuft einen Kalendermonat weiter.
- **Mit Zeitplan:** Es gilt die Phase, die jetzt dran ist. Preis, Steuer und Zahlungsmittel kommen aus dem Zeitplan; was er nicht nennt, entfällt. Nach der letzten Phase löst sich der Zeitplan (`end_behavior=release`), oder das Abo ist beendet (`cancel`).

Eine Rechnung oder eine Meldung an Hermes entsteht dabei nicht, und die Uhr von Hermes bleibt stehen. Liegt `jetzt` vor dem Ende der Periode, fehlt es oder ist das Abo schon beendet: `400`. Unbekanntes Abo: `404`. Im Test: `wechsleMonat({ abo, jetzt })`.

## `POST /ersatz/stripe-zahlung-abschliessen`

Lässt mit `Authorization: Bearer <ERSATZ_ZUGANG>` die Zahlung einer offenen Rechnung eingehen: `{"client_secret": <aus der Zahlung>}`. Das ersetzt die Freigabe bei der Bank und das Warten auf eine laufende Zahlung. Danach ist die Rechnung bezahlt. Wartete ein Tarifwechsel darauf, gilt am Abo der neue Preis; war das Abo wegen dieser Rechnung überfällig, ist es wieder `active`. Die Antwort ist die Rechnung. Eine Meldung an Hermes entsteht dabei nicht. Unbekannte Zahlung: `404`, Rechnung nicht mehr offen: `400`. Im Test: `schliesseZahlungAb(clientSecret)`.

## `GET /ersatz/pfade`

Liste aller Wege des Ersatzes (`dienst`, `methode`, `vorlage` in OpenAPI-Form), ohne Zugang, ohne Geheimnisse. Die Weiche nimmt nur Anfragen an, die zu einem Eintrag passen. Der Test `test/last/ersatz-beschreibung-abdeckung.test.js` prüft jeden Eintrag gegen die festen Fassungen der Anbieter-Beschreibungen.

Die festen Fassungen liegen unter `test/last/anbieter-beschreibungen/`; Quelle und Abrufdatum stehen in jeder Datei. Neu erzeugt werden sie mit `node test/last/anbieter-beschreibungen/erzeugen.mjs <anbieter> <originaldatei> <quelle> <abgerufen>`.

## `GET /status`

| Feld | Bedeutung |
|---|---|
| `cpu` | CPU-Last des Ersatzes in Prozent der CPU aus `cpuAnzahl`, gemessen über das letzte Zeitfenster; dauerhaft hoch heißt, der Dienst ist zu klein |
| `cpuAnzahl` | CPU, die der Ersatz hat, auch unter 1: `RENDER_CPU_COUNT` (setzt Render selbst), ohne gültigen Wert die Kerne des Rechners |
| `offeneAnfragen` | gerade offene Anfragen, die Status-Abfrage eingeschlossen |
| `gehalteneAnfragen` | Anfragen, deren Antwort wegen `ausbleibt` gerade aussteht; abgebrochene zählen nicht |
| `fehlerquote` | wirksamer Anteil erfundener Fehler in Prozent |
| `rueckfrageAnteil` | wirksamer Anteil der Anrufe mit Rückfrage in Prozent |
| `gespraechMs` | wirksame mittlere Gesprächsdauer |
| `wartezeiten` | `echt`, wenn die Anbieter-Wege so langsam wie in der Produktion antworten, sonst `aus` |
| `stripeGrenzen` | `echt`, wenn der Ersatz Aufrufe wie Stripe begrenzt, sonst `aus` |
| `mitschrift` | `an`, wenn der Ersatz Anfragen für `GET /ersatz/anfragen` aufhebt, sonst `aus` |
| `gescheiterteAuflegebefehle` | Auflegebefehle für aus- und eingehende Anrufe, die der Ersatz seit dem Start oder dem letzten angenommenen `POST /ersatz/einstellungen` mit einem erfundenen Fehler beantwortet hat |
| `abgewieseneStripeAufrufe` | Aufrufe bei Stripe seit dem Start, die der Ersatz wegen `stripeGrenzen` mit `429` abgewiesen hat |
| `abgewieseneStripeMeldungen` | Zustellversuche der Stripe-Meldungen seit dem Start, die Hermes mit `429` abgewiesen hat; jede Wiederholung zählt einzeln |
| `offeneStripeMeldungen` | Stripe-Meldungen, die Hermes noch nicht angenommen hat und die der Ersatz noch zustellt oder wiederholt |
| `nummernabfragen` | Abfragen der Nummernliste (`GET /v1/convai/phone-numbers`) und einzelner Nummern (`GET /v1/convai/phone-numbers/{phone_number_id}`) bei ElevenLabs seit dem Start |
| `commit` | Commit, mit dem der Ersatz läuft (bei Render aus `RENDER_GIT_COMMIT`), sonst leer |
| `unbekanntePfade` | Pfade, die der Ersatz nicht kennt (Antwort `501`); nach einem Smoke-Lauf soll die Liste leer sein |
| `startkennung` | Text, der bei jedem Start des Ersatzes neu entsteht. Ist er am Ende eines Laufs ein anderer als am Anfang, wurde der Ersatz neu gestartet, und seine Zähler gelten nicht |
| `fehlerVonHermes` | Aufrufe an Hermes seit dem Start, die mit einem Status ab `500` oder gar nicht beantwortet wurden, je Pfad ohne Abfrage und je Antwort: `{pfad, antwort, anzahl}`. `antwort` ist der Status oder `"keine"` (Verbindungsfehler, Zeitüberschreitung). Jeder Versuch zählt einzeln, auch wenn ein späterer gelingt |

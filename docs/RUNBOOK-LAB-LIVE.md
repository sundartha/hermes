# RUNBOOK: Lab -> Live (Gateway `Hermes` und Website `apps/web`)

Zweck: Jede Aenderung geht ueber einen Pull Request auf `master`. Nach dem
Merge prueft der Workflow `staging` den Staging-Dienst; die Produktion
bekommt einen Commit per Handstart im Render-Dashboard, nachdem der
`staging`-Lauf dieses Commits gruen war. Der Branch `staging` wird nicht mehr
benutzt.

## Services (Render)

| Rolle | Service | Quelle | Deploy |
|---|---|---|---|
| Staging (Gateway) | `hermes-staging` (Plan: im Render-Dashboard) | `master` | gebaut vom Workflow `staging` ueber die Render-API (`staging-bauen` in `tools/deploy-weg.mjs`); Auto-Deploy bei Render aus (im Dashboard nachgesehen am 2026-12-23) |
| Produktion (Gateway) | `Hermes` (srv-d8m0fhflk1mc73bno570, Plan `0.5c-512mb` laut `render.yaml`) | `master` | nur per Handstart des Commits im Render-Dashboard nach gruenem Handstart-Lauf von `staging` (Auto-Deploy bei Render aus) |
| Labor (Website) | `hermes-web-staging` (srv-d93r4jnlk1mc739s504g) | `master` | gebaut vom Workflow `staging`; dazu baut Render selbst bei jedem Commit (Auto-Deploy "On Commit", im Dashboard nachgesehen am 2026-12-23; umstellen: "Auto-Deploy bei Render") |
| Website live | `hermes-web` (srv-d8tbfghkh4rs73bs63pg) | `master` | nur per Handstart im Render-Dashboard; Auto-Deploy bei Render aus (seit dem 2026-12-24) |

Die Adressen und die Dienst-ID sind oeffentlich und stehen fest in den
Workflows, nicht als GitHub-Variablen: `STAGING_URL` =
`https://hermes-staging-erpv.onrender.com` (staging.yml), `PRODUKTION_URL` =
`https://app.sundartha.com` und `RENDER_SERVICE_ID` =
`srv-d8m0fhflk1mc73bno570` (notfall.yml). Aendert sich einer dieser Werte, geht
die Aenderung als Pull Request in die Workflow-Datei. Beide Dienste melden
unter `/healthz` den Commit, der gerade laeuft.

`HERMES_DEPLOY_TOKEN` ist das Token, mit dem der Workflow `notfall` die
Anrufpause setzt und liest und laufende Anrufe meldet (`anrufpause` in
`tools/deploy-weg/deploy.mjs`; die Produktion prueft es in
`deployTokenAbgewiesen`, `src/routes/intern-anrufe-laufend.js`). Das Format
steht in `tools/deploy-weg/einstellungen.mjs` als Muster fuer `HERMES_DEPLOY_TOKEN`; es steht mit demselben Wert an
zwei Stellen: als Secret im GitHub-Environment `produktion` und als
Umgebungsvariable beim Render-Dienst `Hermes`. Fehlt es auf dem
Server oder passt es nicht zum Muster, lehnt die Produktion die Anfragen von
`notfall` ab.

Der Gateway baut und serviert das Website-Build mit (`app.sundartha.com`).
Eine Aenderung unter `apps/web/` geht deshalb auch mit dem naechsten
Produktions-Deploy (Handstart im Render-Dashboard) hinaus.

Das Labor traegt `X-Robots-Tag: noindex` (kein SEO-Leak) und spiegelt die
Live-CSP (`default-src 'self'; script-src 'self'; ...`) — was im Labor
funktioniert, funktioniert auch live; was die CSP blockt, faellt schon im
Labor auf. `PUBLIC_GATEWAY_URL` ist gesetzt (routes.js ist fail-closed,
ohne die Var bricht der Build ab).

## Ablauf

1. **Arbeiten:** eigener Branch, Pull Request auf `master`. Website-Arbeit
   lokal mit `npm --prefix apps/web run dev`. Gemergt wird nur, wenn alle
   Pflicht-Checks aus dem Regelsatz fuer `master` gruen sind. Ein Approve
   oder Label ist derzeit nicht noetig.
2. **Merge auf `master`:** Der Workflow `staging` baut `hermes-staging`
   und das Website-Labor (Punkt 3). Sichtpruefung der Website im Labor:
   https://hermes-web-staging.onrender.com — Desktop, mobil,
   Browser-Konsole (CSP-Verstoesse erscheinen dort).
3. **Workflow `staging`** (startet bei jedem Push auf `master`):
   - Job `entscheiden` ruft `staging-entscheiden` auf (Regel, Schwelle und
     Pfadlisten: `stagingBauen` in `tools/deploy-weg/staging.mjs`,
     `STAGING_BAU_SCHWELLE` und `STAGING_SOFORT_PFADE` in
     `tools/deploy-weg/einstellungen.mjs`). Lautet das Urteil "nicht bauen",
     endet der Lauf gruen mit der Zeile "Staging uebersprungen: N von M
     Merges"; der Job `staging` ist dann uebersprungen und zaehlt weder als
     gruener Staging-Lauf fuer einen Produktions-Deploy noch als roter Lauf;
   - sonst loest der Job `staging` vor dem Abwarten `staging-bauen` fuer
     genau diesen Commit aus (Secret `RENDER_API_KEY`);
   - wartet, bis `/healthz` von Staging genau diesen Commit meldet
     (hoechstens 20 Minuten, sonst rot; bei der Schutzgrenze nennt das Log
     je Staging-Dienst die letzten Render-Deploys mit Status, Commit und
     Zeitpunkt, Zeilen "Render-Deploy <Dienst>: ...");
   - prueft Staging ohne Zugangsdaten (`scripts/probe-auth.sh`) und dass
     `POST /mcp` ohne Anmeldung mit 401 abgelehnt wird;
   - meldet Staging schon einen neueren master-Commit, endet der Lauf rot
     ("ueberholt"). Kommen zwei Merges kurz hintereinander, bricht der
     aeltere Lauf ab; in die Produktion geht dann nur der neuere Commit.
4. **Produktions-Deploy** (nur Antonio20045 oder jonas986): Nach einem gruenen
   Handstart-Lauf (`workflow_dispatch`, ohne `alarmprobe`) von `staging` fuer genau den
   Commit, den Staging zeigt, startet der Deploy von Hand im
   Render-Dashboard -> `Hermes` -> "Manual Deploy" -> den Commit
   waehlen. Danach mit `/healthz` pruefen, dass die Produktion den Commit
   meldet. Vor dem ersten Produktions-Deploy, der Stripe Tax im Checkout
   enthaelt, die Checkliste in `docs/RUNBOOK-STRIPE-LIVE.md`, Abschnitt
   "Stripe Tax", abhaken. Ein laufender Anruf bricht den Deploy auch beim Umschalten
   (`update_in_progress`) nicht ab, wird aber gekappt: #3375 (Anrufe
   ueberleben den Deploy ueber mehrere Instanzen) ist offen, die Produktion
   laeuft mit einer Instanz.
   - **Aufwachen:** Die Produktion laeuft auf einem bezahlten Plan und
     schlaeft nicht ein. Ein Dienst auf Render Free schlaeft nach 15 Minuten
     ohne Verkehr ein; das Aufwachen dauert etwa eine Minute, solange zeigt
     Render eine Ladeseite. Der Workflow `notfall` weckt die Produktion
     trotzdem vor jeder Abfrage: `/healthz` mit 90 Sekunden Frist, alle 20
     Sekunden erneut, hoechstens 5 Minuten. Wach ist sie erst, wenn
     `/healthz` mit HTTP 200 als JSON einen 40-stelligen Commit meldet; die
     Ladeseite zaehlt nicht. Staging weckt die bestehende Warteschleife aus
     Schritt 3 mit.
5. **Hoertest:** Aendert ein Deploy den Prompt, die Sprach-Bausteine oder die
   Agent-Datei, vorher einen Testanruf ueber Staging machen: klingt der
   Agent richtig, sagt er das Richtige, in der richtigen Sprache und Stimme?
   Erst danach den Handstart aus Schritt 4.
6. **Rollback:**
   - Workflow `notfall` mit `zurueckrollen` (Anrufpause und Aufwecken wie im
     Workflow beschrieben), oder Render-Dashboard -> `Hermes` ->
     Deploys -> den frueheren Deploy waehlen -> "Rollback" -> "Rollback to
     this deploy" (Sekunden). Wie weit zurueck das geht, haengt am Tarif des
     Render-Workspace (https://render.com/docs/rollbacks). Render schaltet
     dabei Auto-Deploy ab; bei `Hermes` ist es ohnehin aus. Danach mit `/healthz` pruefen,
     welcher Commit in der Produktion laeuft.
   - Die Ursache mit `git revert` auf einem eigenen Branch per Pull Request
     beheben; der Revert geht denselben Weg wie oben. Die Korrektur geht mit
     dem naechsten Handstart in die Produktion.
7. **Token wechseln** (`HERMES_DEPLOY_TOKEN`): neuen Wert an beiden Stellen
   eintragen (GitHub-Environment `produktion` und Render `Hermes`).
   Render uebernimmt den neuen Wert erst mit einem Deploy. Danach deployt Antonio den Commit, den
   `/healthz` der Produktion gerade meldet, einmal von Hand im
   Render-Dashboard; so kommt kein neuer Code live. Bis dahin lehnt die
   Produktion die Anrufpause von `notfall` mit HTTP 401 ab.

## Abhaengigkeits-Updates (Issue #3458)

Zweck: npm-Pakete im Wurzelpaket und in `apps/web`, GitHub Actions und die
Node-Hauptversion werden erkannt und nach einer Wartezeit als PR geoeffnet.
Update-PRs werden nicht automatisch gemergt: Sie bleiben offen, bis Antonio sie
ansieht; GitHub fragt ihn ueber `.github/CODEOWNERS` als Pruefer an. Der Deploy geht den ueblichen Weg (`staging`, dann Handstart der
Produktion); es gibt keinen Sonderweg und keine neue Umgebungsvariable an Hermes.
Keine Pruefung wird dafuer gelockert.

**Regeln je Art.** Die Art eines Update-PRs folgt aus dem hoechsten
Versionssprung im PR; ein Sammel-PR mit einem Major gilt als `major`.

| Art | Wartezeit (Quelle) | Urteil und Merge |
|---|---|---|
| `patch` | `.github/dependabot.yml` (`cooldown`), Mindestalter in `tools/lockfile-alter.mjs` | bleibt offen bis Antonio |
| `minor` | wie `patch` | bleibt offen bis Antonio; Merge durch Antonio |
| `major` | wie `patch`, ein PR je Major | bleibt offen bis Antonio; Merge durch Antonio |
| `actions` | `.github/dependabot.yml` (`github-actions`), Wartezeit nur dort | wie `patch`; ein Sprung der Hauptversion zaehlt als `major` |

Die Werte der Wartezeiten stehen nur in ihren Quellen
(`.github/dependabot.yml`, `tools/lockfile-alter.mjs`). Ein npm-Fix, der juenger
ist als das Mindestalter, braucht einen eigenen PR mit dem Eintrag
`{ "name", "version" }` in `tools/basis/lieferkette-ausnahmen.json` (Advisory-Nummer
im PR-Text); es gibt keinen Schalter.

**Sperrliste.** Ein Paket mit bekannter Unvertraeglichkeit steht in
`.github/dependabot.yml` unter `ignore`, mit `Grund:` und `Ablauf:` im
Kommentar davor. Ohne Grund oder mit abgelaufenem Datum wird der Test rot
(`test/sicherheit/abhaengigkeits-updates-wartezeiten.test.js`).

**Rueckgaengig machen.** Jeder Baustein dieser Automatik ist ein eigener
Merge-Commit; `git revert` des Commits als neuer PR nimmt ihn zurueck.

## Leitplanken

- Der Branch `staging` wird nicht mehr benutzt: keine Pushes, keine Merges
  von dort. Loeschen darf ihn nur Antonio, erst nachdem dieses Runbook auf
  `master` ist und das Website-Labor nachweislich aus `master` baut.
- Die Produktion bekommt nur einen Commit, dessen Handstart-Lauf von `staging` gruen
  war, per Handstart im Render-Dashboard. Ein Deploy desselben Commits von
  Hand nach einem Token-Wechsel (Schritt 7) ist ebenso erlaubt: Render
  uebernimmt den neuen Wert erst mit einem Deploy, bis dahin lehnt die
  Produktion die Anrufpause von `notfall` ab.
- Agent-Konfiguration: je Umgebung eine Datei, `elevenlabs/agent_configs/staging.json`
  und `produktion.json`; welche Datei zu welcher Agent-ID gehoert, steht in
  `elevenlabs/agents.json`. Ablauf: erst `staging.json` aendern und mergen, auf
  Staging testen, dann dieselbe Aenderung in `produktion.json` uebernehmen und
  die Produktion ausrollen (das Ausrollen uebertraegt den Agenten,
  siehe "Uebertragung"). Die `tool_ids` nicht mit uebernehmen: Jede Umgebung hat
  eigene Werkzeuge. Was sich an den Staging-Werkzeugen geaendert hat, von Hand an
  den Produktions-Werkzeugen bei ElevenLabs und in
  `elevenlabs/tool_configs/produktion/` nachziehen. Ein Merge nur an
  `staging.json` baut Staging nicht sofort (`STAGING_SOFORT_PFADE` in `tools/deploy-weg/einstellungen.mjs`); zum
  Testen den Staging-Bau von Hand ausloesen.
- Uebertragung: Die Produktion (`Hermes`) hat in `render.yaml` den
  `preDeployCommand` `npm run elevenlabs:push` (ohne Schalter), jedes Ausrollen
  uebertraegt also die Agent-Datei vor dem Start des neuen Codes. Der Befehl startet das offizielle
  ElevenLabs-CLI (`@elevenlabs/cli`, Version in `package.json`) und uebertraegt
  nur den Agenten aus der `ELEVENLABS_AGENT_ID` des Dienstes, mit dessen
  `ELEVENLABS_API_KEY`. Fehlt eines von beiden oder steht die ID nicht in
  `elevenlabs/agents.json`, bricht der Befehl ab; Exit ungleich 0 bricht den
  Deploy ab (HTTP-Fehler, fehlende ID oder fehlender Schluessel). Nach dem
  PATCH liest das CLI den Agenten zurueck. Fehlt ein Feld der Datei in der
  Antwort, nennt es das Feld als Warnung (`were not persisted by the API`) und
  endet trotzdem mit Exit 0; einen anderen zurueckgegebenen Wert meldet es
  nicht. Nach einem Deploy mit geaenderter Agent-Datei das Protokoll des
  `preDeployCommand` lesen. Wertabweichungen faengt nur die Staging-Probe, und
  nur fuer die Felder aus `PROBE_AGENT_FELDER` (`src/begriffe/anrufe.ts`).
  Den `preDeployCommand` aendern nur Antonio oder Jonas (Staging zuerst).
  `elevenlabs/tool_configs/<umgebung>/` beschreibt die Werkzeuge nur und wird
  nicht uebertragen. Das Workspace-Geheimnis `hermes_init_webhook_token` muss vorher
  bei ElevenLabs angelegt sein, je ein Wert fuer `production` und `staging`.
- Dienste, die auf Free laufen: 750 Free-Stunden je Workspace und Monat;
  danach setzt Render alle Free-Dienste bis Monatsende aus. Ist ein
  Staging-Dienst darunter, endet `staging` rot.
- Bekannte Luecke: der Deploy fragt nicht nach laufenden Anrufen; ein Anruf
  kann also jederzeit beim Umschalten laufen. Der alte Prozess wartet beim Beenden hoechstens
  die Gesamtfrist `SHUTDOWN_DRAIN_TIMEOUT_MS` (Standard in `src/konfiguration/rohwerte-server.ts`) und
  fuehrt Anrufe nicht zu Ende. Er wartet zuerst auf offene Anfragen, danach
  wartet er auf die laufenden Schreibvorgaenge; laeuft die Gesamtfrist ab, endet der
  Prozess mit Exit `1` und einer Logzeile. Preis: Anbieter koennen waehrend
  des Stoppens bis zum Ablauf der Gesamtfrist `503` sehen.
- Notaus: erster Schritt ist `POST /intern/anrufpause`, damit keine neuen
  Anrufe ausgeloest werden; erst danach Dienst stoppen oder Schalter setzen.
- `hermes-web` baut nicht bei jedem Merge: eine Aenderung unter `apps/web/` oder
  `src/ui/` (von dort kommt die Anrufkarte der Startseite) geht auf der
  Live-Website erst mit einem Handstart live, auch ein Abhaengigkeits-Update
  oder dessen Ruecknahme. Stand und Ruecknahme: "Auto-Deploy bei Render".
- Welche Pfade bei Render keinen Bau ausloesen, steht in `render.yaml` unter
  `buildFilter` bei `Hermes` und `hermes-web`; die Liste ist
  `RENDER_AUSGENOMMENE_PFADE` in `tools/deploy-weg/einstellungen.mjs`, ein Test
  haelt beide gleich. Rueckname: den Eintrag in beiden streichen. Wird ein
  ausgenommener Pfad doch zur Laufzeit oder im Bau gelesen, geht eine
  Aenderung dort erst beim naechsten Bau aus anderem Anlass raus.
- CSP beachten: keine Inline-Skripte, kein `eval`. three.js/WebGL ist mit
  `script-src 'self'` kompatibel, solange alles gebundelt ist.
- `public/`-Assets werden nicht gehasht: bei Aenderungen Dateinamen
  versionieren und pfadgenaue Cache-Header mitziehen (Muster: Hero-Video
  in render.yaml).
- Ein Standardwert steht nur im Code. In `render.yaml` steht nur, was bei
  Render gesetzt ist.

## Staging gegen Live vergleichen

`npm run staging-live-vergleich < <Eingabedatei>` (`scripts/staging-live-vergleich.mjs`) fragt beide Seiten nur lesend ab und nennt je Abweichung eine Zeile mit dem Wert links und rechts. Die Eingabe ist JSON auf der Standardeingabe; welche Angaben je Seite noetig sind und welche freiwillig, steht in `einstellung` und `vergleicheUmgebungen` im Skript. Der Befehl vergleicht nur die Statusseiten und braucht keinen ElevenLabs-Schluessel. Die Bedeutung der Exit-Codes steht in den `EXIT_`-Konstanten des Skripts. Die Eingabedatei enthaelt Zugangsdaten: ausserhalb des Repos ablegen und nach dem Lauf loeschen.

Die Begruessung ist kein Wert je Umgebung: ihr gesprochener Text kommt auf beiden Seiten aus `src/i18n/eroeffnung.ts` und `src/i18n/locales.ts`.

## Render-Bauminuten aufgebraucht

Erkennungszeichen:

- Im Workflow `staging` endet der Schritt "Staging abwarten und pruefen" an
  der Schutzgrenze ("Schutzgrenze im Schritt staging erreicht"), die Zeilen
  "Render-Deploy <Dienst>: ..." darunter zeigen fehlgeschlagene Deploys.
- In den Ereignissen des Dienstes bei Render steht
  `pipeline_minutes_exhausted`.
- Der Deploy endet nach etwa 2 Sekunden mit `build_failed`: Render fuehrt den
  Bau gar nicht aus. Am Commit oder am Start liegt es dann nicht.

Das Kontingent gilt fuer den ganzen Render-Workspace, also auch fuer Live: Bis
es wieder da ist, ist auch fuer `Hermes` kein Bau zu erwarten.

Es wird gewartet, bis das neue Kontingent da ist, oder ein Mensch gibt Geld
frei. Ein Agent hinterlegt keine Zahlungsart und setzt kein Ausgabenlimit.
Regeln und Kosten stehen bei Render:
https://render.com/docs/build-pipeline

Danach den Lauf von `staging` auf `master` erneut ausloesen oder den naechsten
Merge abwarten. Behoben ist es erst, wenn der Lauf gruen ist und `/healthz` von
Staging dessen Commit meldet.

## Auto-Deploy bei Render

Dienstnamen und IDs stehen oben unter "Services (Render)". Die Schritte hier
aendern die Produktion bei Render; sie loesen nur Antonio oder Jonas aus.

### Website live (`hermes-web`)

Auto-Deploy steht bei Render seit dem 2026-12-24 auf "Off", wie `autoDeploy` in
`render.yaml`.

**Website live bringen:**

1. Im Labor pruefen. Ist der Stand dort noch nicht gebaut: GitHub -> Actions ->
   Workflow `staging` -> "Run workflow" auf `master`, ohne Alarmprobe.
2. Render-Dashboard -> `hermes-web` -> "Deploys" -> "Manual Deploy" -> "Deploy a
   specific commit" und den im Labor geprueften Commit waehlen.

**Ruecknahme:** Pull Request, der `autoDeploy` bei `hermes-web` in `render.yaml`
auf `true` setzt und den Test
`test/werkzeuge/website-live-nur-per-handstart.test.js` anpasst; dazu im
Render-Dashboard "Auto-Deploy" auf "On Commit".

### Staging (`hermes-staging`, `hermes-web-staging`)

Beide stehen in `render-staging.yaml`, nicht in `render.yaml`. Dort steht nur, was
bei Render gesetzt ist; Geheimnisse stehen nur mit Namen. Auto-Deploy schaltet ein Handbefehl mit
`RENDER_API_KEY` in der Umgebung (Wert nie in Repo, Chat oder Ticket; weitere
Werte: Befehl `staging-autodeploy` in `tools/deploy-weg/einstellungen.mjs`):

- Aus: `node tools/deploy-weg.mjs staging-autodeploy --auto aus`
- Ruecknahme auf "On Commit":
  `node tools/deploy-weg.mjs staging-autodeploy --auto an`

Je Dienst meldet der Befehl den neuen Stand; ein zweiter Lauf aendert nichts.
`--auto an` bringt nur den Bau durch Render bei jedem Commit zurueck. Der
Workflow `staging` entscheidet weiter selbst, und ein uebersprungener Lauf
zaehlt weiter nicht als gruener Staging-Lauf fuer einen Produktions-Deploy. Soll der Workflow wieder bei
jedem Merge mit ausgelieferten Pfaden bauen und pruefen, geht
`STAGING_BAU_SCHWELLE` in `tools/deploy-weg/einstellungen.mjs` per Pull Request
auf 1.

## Blueprint einmal verbinden

Handschritt fuer Antonio, einmalig: `render.yaml` wird als Blueprint mit den
bestehenden Diensten `Hermes`, `hermes-web` und der Datenbank `hermes-db`
verbunden. Nicht ueber das Dashboard verbinden, das legt bei gleichen Namen neue
Dienste an. Befehle und Verhalten: https://render.com/docs/cli-reference

1. Anlegen. Das zeigt nur den Plan und wendet nichts an:
   `render blueprints create --repo https://github.com/sundartha/hermes --branch master --existing-resources adopt --auto-sync=false`
   Die Blueprint-ID (`exs-...`) aus der Ausgabe notieren. `create` nur dieses eine
   Mal ausfuehren.
2. Den Plan lesen. Zeigt er einen neuen Dienst, eine neue Datenbank oder
   irgendeine Aenderung an einem bestehenden Dienst oder der Datenbank, nicht
   freigeben, sondern klaeren: `adopt` gleicht Bestehendes an die Datei an
   (https://render.com/docs/infrastructure-as-code). Einzige bekannte Ausnahme
   ist die Cache-Regel fuer das Hero-Video bei `hermes-web`: Sie steht in
   `render.yaml`, `sundartha.com` lieferte sie am 2026-12-24 nicht aus, und das
   Verbinden kann sie einschalten. Das ist unschaedlich, weil der Dateiname
   versioniert ist.
3. Nachsehen, ob es `~/.render/state/manual-env-vars/<Blueprint-ID>.json` gibt.
   Verlangt der Plan Werte von Hand, legt `create` diese Datei mit leeren Werten
   an, und `approve` uebernimmt leere Werte als leeren Text. Bei bestehenden
   Diensten sollte es sie nicht geben. Gibt es sie, nicht freigeben, sondern
   klaeren.
4. Freigeben: `render blueprints approve <Blueprint-ID>`. Erst das wendet den
   Plan an. Es kann Dienste neu ausliefern und zaehlt wie ein Ausrollen: vorher
   gelten die Bedingungen aus "Ablauf", Schritt 4 und 5, und ein laufender Anruf
   kann gekappt werden. Einen Commit kann man dabei nicht waehlen, und welchen
   Render ausliefert, sagt die gelesene Doku nicht. Deshalb direkt vor der
   Freigabe pruefen: Die Spitze von `master` ist der Commit mit dem gruenen
   Handstart-Lauf von `staging`. Sonst nicht freigeben. Ausserdem den Commit
   notieren, den `/healthz` der Produktion jetzt meldet.
5. `approve` wartet nicht, bis der Sync fertig ist. Erst im Render-Dashboard
   abwarten, bis der Sync und ein davon ausgeloester Deploy fertig sind, dann
   `/healthz` der Produktion lesen:
   - Der in Schritt 4 notierte Commit: `Hermes` wurde nicht neu ausgeliefert,
     nichts zu tun.
   - Der in Staging gepruefte Commit: in Ordnung.
   - Nur bei einem dritten Commit gilt "Ablauf", Schritt 6 (Rollback).

Ein Plan, der nicht innerhalb von 24 Stunden freigegeben wird, verfaellt. Nach
einem verfallenen oder nicht freigegebenen Plan `create` nicht wiederholen,
sondern mit `render blueprints plan <Blueprint-ID>` einen neuen Plan holen und
wieder ab Schritt 2 vorgehen.

### Blueprint fuer Staging

Handschritt fuer Antonio, einmalig: `render-staging.yaml` ist ein eigener
Blueprint fuer `hermes-staging`, `hermes-web-staging` und `hermes-ersatz`,
damit eine Aenderung an Staging nie im Plan der Produktion landet. Anlegen:
`render blueprints create --name hermes-staging --path render-staging.yaml --repo https://github.com/sundartha/hermes --branch master --existing-resources adopt --auto-sync=false`

Dann gelten die Schritte 2 und 3 von oben (Plan lesen, `manual-env-vars`
pruefen), `approve` erst nach geprueftem Plan, und der Plan verfaellt nach 24
Stunden. Schritt 4 und 5 gelten fuer Staging so:

- Vor `approve` darf auf Staging kein Anruf und kein Lasttest laufen: Die
  Freigabe kann `hermes-staging` neu ausliefern und einen Anruf kappen.
- Danach im Dashboard den Sync und Deploy abwarten und `/healthz` von
  `https://hermes-staging-erpv.onrender.com` lesen, nicht das der Produktion.
- Auto Sync bleibt dauerhaft aus. Sonst koennte ein Merge mitten im Lasttest die
  Gruppe zurueckstellen: Dann ist `staging-last` statt `staging-echt`
  verknuepft, die Datei nennt aber `staging-echt`. Solange ein Lasttest laeuft
  oder `staging-last` verknuepft ist, nichts freigeben.
- Die Gruppe im Dashboard nicht von Hand wechseln: Der Ablauf „Lasttest“ stellt
  um und am Ende zurueck. Ist `staging-last` noch verknuepft, obwohl kein
  Lasttest laeuft, den Ablauf „staging“ auf `master` starten. Er stellt vor dem Bauen den Normalmodus her.
- Vor jeder Freigabe muss der Plan ohne geaenderte Werte sein. Weicht ein Wert
  ab, weil er bei Render inzwischen anders steht, zuerst die Datei per Pull
  Request nachziehen.

## Roter Staging-Nachtlauf im Slack-Kanal

Ist der Nachtlauf (`.github/workflows/staging.yml`) rot, schreibt der Schritt „Roten Nachtlauf melden“ zusätzlich zum Issue eine Nachricht an den Slack-Eingang aus dem Secret `SLACK_ALERT_URL` (Kanal #hermes-betrieb) und, freiwillig als zweiten Weg, einen Vorfall an den Better-Stack-Eingang aus `BETTER_STACK_ALERT_URL`. Den Slack-Webhook legen Antonio oder Jonas in den GitHub-Secrets an, nicht der Agent. Der Schritt „Roten Staging-Deploy melden“ und die Frühwarn-Probe (`scripts/anruf-probe/probe.mjs`, verlangt mindestens eines der beiden Secrets) melden auf denselben Wegen. Fehlt ein Secret, überspringt der Schritt diesen Weg und sagt das im Lauf. Wurde das Issue „Staging-Nachtlauf rot“ vor weniger als 60 Minuten zuletzt geändert, geht auf keinem Weg eine zweite Meldung raus (Quelle: `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`). Nimmt ein Weg nicht an, bleibt der Lauf wie er ist. Erster Schritt: den verlinkten Lauf öffnen.

Meldet eine Statusseite von Telnyx oder ElevenLabs gerade eine Störung, steht in der Meldung zusätzlich die Zeile „Anbieter meldet gerade Störung: <Anbieter>“. Das ist nur ein Hinweis für die Ursachensuche: Er löst keine Meldung aus, ändert weder Entprellung noch Issue, und eine nicht erreichbare Statusseite lässt die Zeile weg. Adressen und Stufen stehen in `tools/deploy-weg/einstellungen.mjs` (`anbieterStatusBauen`) und `tools/deploy-weg/netz.mjs` (`anbieterStoerungen`).

Ein roter Staging-Deploy-Lauf (Ereignis `push` nach master; der Push-Lauf deployt und prüft Staging, ruft aber keine Anrufprobe) meldet genauso über den Schritt „Roten Staging-Deploy melden“: Issue „Staging-Deploy rot“, Vorfall `deploy-staging`, entprellt je Stunde über `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`. Das Issue bleibt offen, auch wenn der nächste Lauf grün wird; schließen tut es der Mensch nach der Ursache.

## Anrufprobe gegen Staging

Einmaliger Handschritt: Auf hermes-staging steht `PER_TARGET_CALL_CAP=20` (Grenze je Zielnummer, also 2 × `MAX_ANRUFE` in `scripts/anruf-probe/probe.mjs`): Staging zählt über ein gleitendes Fenster von 24 h (`PER_TARGET_WINDOW_MS`), die Probe je UTC-Tag, im gleitenden Fenster können also bis zu 2 × `MAX_ANRUFE` Probe-Anrufe liegen. Ohne ihn lehnt Staging Probe-Anrufe mit `ziel_limit` ab.

Die Anrufprobe ruft in festem Takt die eigene Staging-Nummer an und prüft Annahme, Eröffnung, Dauer und Status; Kern, Grenzwerte und Wiederholregel stehen in `scripts/anruf-probe/` (Urteil in `urteil.mjs`, Abstand in `wiederholung.mjs`, Tagesgrenzen in `probe.mjs`). Sie läuft als Schritt „Anrufprobe“ im Job `staging` in `.github/workflows/staging.yml`: nach dem grünen Staging-Abwarten im Zeitplan (die Uhrzeit steht unter `schedule`) und per Handstart, nie bei `push`; der Schritt „Offene Probe-Anrufe beenden“ läuft bei Zeitplan und Handstart immer (mit `always()`) und legt Probe-Anrufe auf, die nach einem Abbruch noch offen sind. Der erste rote Gesprächsversuch ist nur ein Hinweis im Lauf, die Zeile `Erstversuch rot: <Gründe>` nennt ihn im selben Format wie `Probe rot:` (mit `grund=` und `text=`), auch wenn die Wiederholung grün oder aus anderem Grund rot wird; erst die rote Wiederholung meldet (Ausnahme: die Vorab-Prüfung unten) über die Wege aus „Roter Staging-Nachtlauf im Slack-Kanal“. Jeder Lauf der Probe (Handstart, Zeitplan) ohne eine der Variablen `STAGING_PROBE_ZIEL`, `STAGING_PROBE_AUFTRAGGEBER`, `STAGING_PROBE_VORNAME`, ohne das Secret `STAGING_PROBE_TOKEN` oder ohne Alarmweg endet rot mit `probe_uebersprungen_<name>_fehlt` und löst über die Schritte „Roten Staging-Deploy melden“ bzw. „Roten Nachtlauf melden“ den Alarm aus; nur der Aufräum-Schritt „Offene Probe-Anrufe beenden“ bleibt ohne Variable übersprungen. Antonio oder Jonas legen in GitHub die Variablen `STAGING_PROBE_ZIEL` (die Staging-Empfangsnummer), `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` (Auftraggeber und Vorname des Staging-Zugangs, sie bestimmen die erwartete Eröffnung) an; das Secret `STAGING_PROBE_TOKEN` trägt denselben Wert wie `HERMES_PROBE_TOKEN` auf der Staging-Instanz (Quelle: `config.auth.probeToken` in `src/konfiguration/rohwerte-auth.ts`); die Probe ruft damit nur `POST /intern/probe/mcp` (Route `src/mcp/routen/intern-probe-mcp.js`), nicht `/mcp`, und arbeitet immer als Bootstrap-Mandant `owner` der Staging-Instanz, dessen Profil zu `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` passen muss; `HERMES_PROBE_TOKEN` wird auf Live nie gesetzt. Lehnt die Staging-Instanz den Probe-Anruf ab, nennt die Zeile `Probe rot: messung grund=mcp_place_call_fehlgeschlagen:<Grund>` den Schlüssel des festen Ablehnungstexts (Quelle: `detailVon` in `scripts/anruf-probe/anrufer.mjs`, Texte in `src/i18n/mcp-denial-texts.ts` und `src/i18n/mcp-texts.ts`); `keine_identitaet` heißt, dass dem Mandanten `owner` der Auftraggeber-Name fehlt (Tor `owner_name` in `src/anrufe/outbound-gates.ts`). Bei einem Fehler ohne festen Text hängt die Zeile den maskierten Auszug des Werkzeugtexts an (`... grund=mcp_place_call_fehlgeschlagen:<Klasse> text="<Auszug>"`; Länge, Ziffern-, Wort- und Token-Maske stehen in `auszugVon`, die Zuordnung zu Klasse und Auszug in `detailVon`, beides in `scripts/anruf-probe/anrufer.mjs`). Handstart mit `absichtlich_rot` macht auch die Probe rot und löst den Alarm aus. Auf Live läuft die Probe nie. Weicht das Ziel ab, nennt die Zeile `probe_ziel_unerlaubt:` den Grund `adresse_nicht_staging`, `nummer_nicht_lesbar` oder `nummer_weicht_ab` (dann mit den letzten vier Ziffern beider Nummern; Leerzeichen, Bindestriche, Klammern und Punkte zählen nicht als Abweichung; Quelle: `zielGeprueft` in `scripts/anruf-probe/probe.mjs`). Nach einem grünen Zeitplan-Lauf meldet der Schritt „Lebenszeichen Anrufprobe“ der Better-Stack-Überwachung, dass die Probe lief; die Adresse steht im Secret `BETTER_STACK_HEARTBEAT_PROBE`, fehlt es, überspringt der Schritt (Quelle: `heartbeatMelden` in `tools/deploy-weg/hoertest.mjs`). Das Secret legen Antonio oder Jonas an.

Vorab-Prüfung: Nach Zielprüfung und Tagesgrenze und vor dem ersten Anruf stellt die Probe je Lauf eine Abfrage, die Methode `probe/voraussetzungen` auf `POST /intern/probe/mcp` mit den Sollwerten aus `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` (Probe-Seite `scripts/anruf-probe/vorab.mjs`, Prüfung `mandantMaengel` in `src/mcp/routen/intern-probe-mcp.js`). Bei einem Mangel ruft sie nicht an, schreibt alle Namen in eine Zeile `Probe rot: <Namen>` und meldet sofort, ohne Wiederholung, mit „Es fand kein Anruf statt“ über die Wege aus „Roter Staging-Nachtlauf im Slack-Kanal“. Die Namen stehen in `PROBE_MANGEL` (`src/begriffe/anrufe.ts`) und betreffen den Mandanten `owner` der Staging-Instanz: `mandant_nicht_aktiv`, `auftraggeber_fehlt`, `auftraggeber_weicht_ab`, `vorname_weicht_ab` (der in der Begrüßung wirksame Vorname, Quelle: `kontextAusKunde` in `src/store/kunde-sql.ts`); Leerraum am Rand zählt nicht. Auftraggeber und Vorname des Mandanten setzt ein Mensch. `vorab_nicht_lesbar` heißt, dass die Abfrage scheiterte (HTTP-Fehler, unbekannte Methode, Zeitüberschreitung oder unlesbare Antwort), zum Beispiel weil Staging einen Stand ohne die Methode fährt oder den Probe-Wert abweist. Der Aufruf `auflegen` fragt kein Vorab ab.

Agent-Einstellung im Vorab: Dieselbe Abfrage liest den Staging-Agenten mit dem Schlüssel des Dienstes (Agent: `ELEVENLABS_AGENT_ID` der Staging-Instanz) und vergleicht die Felder aus `PROBE_AGENT_FELDER` (`src/begriffe/anrufe.ts`) unter `conversation_config` mit der Datei des eigenen Agenten aus `elevenlabs/agent_configs/` (Zuordnung: `elevenlabs/agents.json`; Quelle: `probeAgentMaengel` in `src/elevenlabs/probe-agent-einstellung.ts`). Jedes abweichende oder fehlende Feld heißt `agent_weicht_ab:<Feld>`; weder Route noch Ausgabe nennen Werte. `agent_nicht_lesbar` heißt, dass auch der zweite Leseversuch scheiterte (HTTP-Fehler, Zeitüberschreitung nach `FRIST_JE_VERSUCH_MS` je Versuch oder Antwort ohne `conversation_config`). Beides macht wie jede rote Probe den Staging-Lauf rot; ein Produktions-Deploy wartet auf einen gruenen Lauf. Eine Abweichung behebt ein Mensch durch den Push der Datei des Staging-Agenten (`npm run elevenlabs:push`), nie durch Kürzen der Feldliste. Der Vergleich deckt nur diese Felder ab; fuer andere Felder gibt es keinen Wertvergleich, das CLI meldet beim Push nur fehlende Felder (siehe Absatz „Uebertragung“).

Prüfung der Prüfung: Im Zeitplan-Lauf des Jobs `staging` (`.github/workflows/staging.yml`, Schritt „Prüfung der Prüfung (monatlich)“, direkt vor „Heartbeat Nachtlauf“) läuft am Monatsersten (UTC) je Schicht eine absichtlich rote Bedingung und meldet eine als „Probe, kein echter Fehler“ gekennzeichnete Nachricht über `SLACK_ALERT_URL`; die Schichten stehen in `SCHICHTEN` in `tools/deploy-weg/hoertest.mjs` (`monatspruefung`), ein Anruf wird dabei nicht ausgelöst. Je Schicht steht die Zeile „Zeit bis Alarm Schicht <n>: <ms> ms“ im Log und in der Schritt-Zusammenfassung. Wird eine Schicht unter der roten Bedingung nicht rot, antwortet Slack nicht mit 2xx oder fehlt `SLACK_ALERT_URL`, endet der Schritt rot; dann läuft „Heartbeat Nachtlauf“ nicht, und die Better-Stack-Überwachung meldet den fehlenden Heartbeat. An allen anderen Tagen steht „übersprungen (nicht der Monatserste)“ im Log.

Die Probe führt das Gespräch mindestens `MINDESTDAUER_S` (`scripts/anruf-probe/urteil.mjs`) Sekunden und ist rot mit `zu_kurz`, wenn der Anruf früher endet. Die Probe spricht Englisch (`RUECKFALL_SPRACHE`, die Sprache, mit der eingehende Anrufe beginnen). Als Begrüßung gilt die erste Agent-Zeile mit Text, also mit mindestens einem Buchstaben oder einer Ziffer, im eingehenden Gegenanruf, gelesen während des Anrufs (`list_calls` nach laufendem eingehendem Eintrag im Zeitfenster, dann `get_call_status` je Takt); ab ihr zählt auch der Stillstand. Der ausgehende Anruf enthält sie nicht, dort spielt Hermes zuerst den Vorspann. Die Probe ist rot mit `keine_antwort`, wenn nach der Begrüßung keine weitere Agent-Zeile mit Text im Gegenanruf kommt (Quelle: `verlaufErgebnis` in `scripts/anruf-probe/anrufer.mjs`).

Drei weitere Gründe leitet `befundeVon` in `scripts/anruf-probe/anrufer.mjs` ab: `rauschzeile_beantwortet`, wenn im ausgehenden Anruf vor der ersten Zeile der Gegenseite mit Text auf eine Zeile der Gegenseite ohne Text (zum Beispiel `...`) als Nächstes eine Agent-Zeile folgt; `vorspann_stumm`, wenn `get_call_status` den Fehlergrund `VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT` (`src/elevenlabs/vorspann-pruefung.ts`) meldet; `antwort_falsche_sprache`, wenn im ausgehenden Anruf eine Zeile nach der ersten Zeile der Gegenseite mit Text (Agent oder Gegenseite) aus einer der Wortlisten in `FREMDSPRACHEN` (Deutsch, Spanisch, Französisch) mindestens `MIN_FREMDWOERTER` Wörter enthält und keines aus `ENGLISCH`. Andere Sprachen erkennt die Probe nicht, eine unklare Zeile ist kein Befund. Gelesen werden die Zeilen, die `get_call_status` während des laufenden Anrufs liefert.

Die Probe misst außerdem die Zeit vom Start des Probe-Anrufs bis zum Klingeln am Ziel (Beginn des eingehenden Gegenanrufs in `list_calls`) und ist rot mit `klingeln_zu_spaet`, wenn sie über der Grenze liegt, bzw. mit `klingeln_fehlt`, wenn kein Wert lesbar ist (Grenze: `KLINGELN_GRENZE_S` in `scripts/anruf-probe/urteil.mjs`; Messung: `klingelnSekunden` in `scripts/anruf-probe/anrufer.mjs`). Die Teilzeiten dieser Strecke stehen im Server-Log unter `[el-vorspann] auftrag_bis_wahl` und `auftrag_bis_klingeln`.

Die Probe prüft zusätzlich, dass das Ergebnis vorgetragen wird: nach dem Anrufende muss `get_call_result` innerhalb der Frist ein nicht leeres `result_summary` liefern und darf nicht `result_pending: true` melden (Quelle: `pickTranscript` in `src/mcp/anruf-ergebnis.ts`), sonst ist die Probe rot mit `ergebnis_fehlt` (Quelle: `ergebnisAbwarten` in `scripts/anruf-probe/anrufer.mjs`, Urteil in `scripts/anruf-probe/urteil.mjs`; der Text der Zusammenfassung wird nie ausgegeben). Eine rote Anrufprobe lässt den Schritt „Heartbeat Nachtlauf“ nicht ausbleiben, er hängt nur an „Staging abwarten und prüfen“ und an der Prüfung der Prüfung; die Probe hat ihren eigenen Heartbeat. Die Probe ist ein Schritt im Staging-Lauf ohne `continue-on-error`; eine doppelt rote Probe beendet den Lauf mit `failure`, und ein Produktions-Deploy wartet auf einen grünen Handstart-Lauf von `staging` für genau den Commit, den Staging zeigt. So macht eine rote Probe den Staging-Lauf rot. Der Alarm kommt aus den Meldeschritten des roten Staging-Laufs.

Ist die Tagesgrenze der Probe erreicht (Quelle: `tagesStandOk` in `scripts/anruf-probe/probe.mjs`), wählt sie nicht und endet rot mit `probe_tageslimit_erreicht`. Der Staging-Lauf ist damit `failure` und macht den Staging-Lauf rot; ein Produktions-Deploy wartet auf einen gruenen Lauf; ein Commit, dessen Handstart-Lauf so endete, braucht erst einen grünen Wiederholungslauf. Eine eigene Alarmmeldung sendet die Probe in diesem Fall nicht; im Zeitplan-Lauf bleibt das Lebenszeichen der Anrufprobe aus.

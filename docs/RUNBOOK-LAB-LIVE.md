# RUNBOOK: Lab -> Live (Gateway `Hermes` und Website `apps/web`)

Zweck: Jede Aenderung geht ueber einen Pull Request auf `master`. Nach dem
Merge prueft der Workflow `staging` den Staging-Dienst; die Produktion
bekommt einen Commit ueber den Workflow `ausrollen`, den ein Mensch startet,
nachdem der `staging`-Lauf dieses Commits gruen war. Der Branch `staging` wird nicht mehr
benutzt.

## Services (Render)

| Rolle | Service | Quelle | Deploy |
|---|---|---|---|
| Staging (Gateway) | `hermes-staging` (Plan: im Render-Dashboard) | `master` | gebaut vom Workflow `staging` ueber die Render-API (`staging-bauen` in `tools/deploy-weg.mjs`); Auto-Deploy bei Render aus (im Dashboard nachgesehen am 2026-12-23) |
| Produktion (Gateway) | `Hermes` (srv-d8m0fhflk1mc73bno570, Plan `0.5c-512mb` laut `render.yaml`) | `master` | nur von Hand ueber den Workflow `ausrollen` nach gruenem Staging-Lauf ("Ablauf", Schritt 4); Auto-Deploy bei Render aus |
| Labor (Website) | `hermes-web-staging` (srv-d93r4jnlk1mc739s504g) | `master` | gebaut vom Workflow `staging`; dazu baut Render selbst bei jedem Commit (Auto-Deploy "On Commit", im Dashboard nachgesehen am 2026-12-23; umstellen: "Auto-Deploy bei Render") |
| Website live | `hermes-web` (srv-d8tbfghkh4rs73bs63pg) | `master` | nur von Hand ueber den Workflow `ausrollen`, zusammen mit `Hermes`; Auto-Deploy bei Render aus (seit dem 2026-12-24) |

Die Adressen und die Dienst-ID sind oeffentlich und stehen fest in den
Workflows, nicht als GitHub-Variablen: `STAGING_URL` =
`https://hermes-staging-erpv.onrender.com` (staging.yml), `PRODUKTION_URL` =
`https://app.sundartha.com` (notfall.yml, ausrollen.yml) und
`RENDER_SERVICE_ID` = `srv-d8m0fhflk1mc73bno570` (notfall.yml). Aendert sich einer dieser Werte, geht
die Aenderung als Pull Request in die Workflow-Datei. Beide Dienste melden
unter `/healthz` den Commit, der gerade laeuft.

`HERMES_DEPLOY_TOKEN` ist das Token, mit dem der Workflow `notfall` die
Anrufpause setzt und liest und laufende Anrufe meldet (`anrufpause` in
`tools/deploy-weg/deploy.mjs`; die Produktion prueft es in
`deployTokenAbgewiesen`, `src/betrieb/routen/intern-anrufe-laufend.ts`). Das Format
steht in `tools/deploy-weg/einstellungen.mjs` als Muster fuer `HERMES_DEPLOY_TOKEN`; es steht mit demselben Wert an
zwei Stellen: als Secret im GitHub-Environment `produktion` und als
Umgebungsvariable beim Render-Dienst `Hermes`. Fehlt es auf dem
Server oder passt es nicht zum Muster, lehnt die Produktion die Anfragen von
`notfall` ab.

Der Gateway baut und serviert das Website-Build mit (`app.sundartha.com`).
Eine Aenderung unter `apps/web/` geht deshalb auch mit dem naechsten
Produktions-Deploy (Workflow `ausrollen`) hinaus. Startseite und Impressum
leiten in der Produktion mit 301 auf `sundartha.com`, auf Staging nicht.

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
4. **Produktions-Deploy** (nur Antonio20045 oder jonas986): Der Workflow
   `ausrollen` bringt `Hermes` und `hermes-web` auf denselben Commit, prueft
   danach die Produktion und meldet das Ergebnis in Slack.
   - **Vorher:** Zeigt der Diff aus "Einen Wert der Produktion aendern" eine
     noch nicht freigegebene Aenderung, zuerst diesen Abschnitt gehen: Ein
     Deploy nimmt die bei Render gespeicherten Werte, nicht die aus
     `render.yaml`. Ausgenommen ist der Verbindungsverteiler: Ohne ihn spricht
     Hermes direkt mit der Datenbank, er darf offen bleiben und wird nur nach
     "Verbindungsverteiler einschalten" freigegeben. Vor dem ersten
     Produktions-Deploy, der Stripe Tax im Checkout enthaelt, die Checkliste in
     `docs/RUNBOOK-STRIPE-LIVE.md`, Abschnitt "Stripe Tax", abhaken.
   - **Starten:** GitHub -> Actions -> `ausrollen` -> "Run workflow" auf
     `master`. Das Feld fuer den Commit leer lassen: Dann nimmt der Ablauf den
     neuesten Commit auf `master` mit gruenem Staging-Lauf. Oder einen Commit
     mit 40 Zeichen eintragen. Danach im Lauf die Umgebung `produktion`
     freigeben ("Review deployments" -> "Approve and deploy").
   - **Bestimmten Stand geprueft?** Dann genau diesen Commit eintragen, zum
     Beispiel nach dem Hoertest (Schritt 5) oder dem Diff aus "Vorher". Beim
     leeren Feld waehlt der Ablauf erst nach der Freigabe, und inzwischen kann
     ein neuerer Commit gruen sein.
   - **Was er ablehnt**, bevor Render einen Auftrag bekommt: einen Commit, der
     nicht auf `master` steht, dessen letzter Staging-Lauf mit Pruefung nicht
     gruen war oder der aelter ist als die Produktion. Ebenso, solange bei
     einem der beiden Dienste noch ein Deploy laeuft. Ein Staging-Lauf mit
     `absichtlich_rot` sperrt den Commit bis zum naechsten gruenen.
   - **Loeschende Migration:** Loescht oder benennt eine Migration Tabellen oder
     Spalten um, haelt der Ablauf an und nennt die Dateien. Das Haekchen nur
     setzen, wenn der Code, der jetzt in der Produktion laeuft (Commit aus
     `/healthz`), das Geloeschte weder liest noch schreibt. Im Zweifel zuerst
     einen Stand ausrollen, der es nicht mehr benutzt. Das Haekchen gilt nur
     zusammen mit einem eingetragenen Commit.
   - **Ergebnis in Slack:** Es nennt den Commit, was live ist, das Ergebnis der
     Pruefung und den Lauf. Zurueck rollt der Ablauf nie von selbst.
     - "Nicht ausgerollt": Den Grund nennt der Lauf.
     - "Unklar, ob ausgerollt": Bei Render nachsehen, ob der Deploy von `Hermes`
       noch laeuft oder schon live ist.
     - "Nur der Server ist ausgerollt": `hermes-web` von Hand mit demselben
       Commit ausrollen ("Website live bringen"), auch wenn die Website gar
       keinen Auftrag bekam. Ein neuer Lauf wuerde auch den Server neu
       ausliefern und koennte Gespraeche kappen.
     - Abweichungen: Den Lauf lesen und bei einem Schaden nach Schritt 6
       zurueckrollen.
   - **In der Stunde danach in Slack:** Ist der Server live, liest der Job
     `nachschau` eine Stunde lang jede Minute die Messwerte der Produktion. Neu
     ist ein Serverfehler (5xx) auf einer Adresse, die in den 24 Stunden davor
     bei der alten Version keinen hatte. Schon einer zaehlt. Am Ende kommt immer
     eine Abschlussmeldung.
     - "Neue Serverfehler nach dem Ausrollen": Kommt wenige Minuten nach dem
       ersten Fehler, je Adresse nur einmal. Weitere Fehler auf derselben
       Adresse zaehlt erst die Abschlussmeldung.
     - "in Ordnung": Gemessen, keine neuen Serverfehler.
     - "Eine Stunde nach dem Ausrollen: neue Serverfehler": Alle betroffenen
       Adressen mit der Anzahl der ganzen Stunde. Ob es ein Vorfall ist,
       entscheidet ein Mensch; der Link oeffnet die Vorlage.
     - "Nicht geprüft": Die Messwerte waren am Ende 10 Minuten lang nicht
       lesbar. Darunter steht, was bis dahin auffiel. Selbst in Grafana unter
       "Fehler je Adresse" nachsehen und die Repo-Geheimnisse
       `STAGING_METRIK_URL` und `STAGING_METRIK_TOKEN` pruefen.
     - "Nicht die ganze Stunde geprüft": Die Version sendet keine Messwerte mehr,
       meist weil inzwischen eine andere live ist.
     - `/api/minutenverbrauch` zaehlt nie mit, weil es ohne Preisliste gewollt
       mit 503 antwortet. Ein echter Fehler nur dort wird nicht gemeldet.
     - Ein roter Job `nachschau` heisst, dass die Abschlussmeldung nicht ankam,
       nicht, dass es Fehler gab. Routen und Anzahlen stehen nie im Protokoll,
       denn es ist oeffentlich.
   - **Nach einem roten Ausrollen den Agenten pruefen:** Der ElevenLabs-Agent
     wird vor dem Start des neuen Codes uebertragen. Scheitert der Deploy danach,
     laeuft der neue Agent mit dem alten Code. Hat sich
     `elevenlabs/agent_configs/produktion.json` geaendert, den Commit noch einmal
     ausrollen, den `/healthz` meldet. Steht er nicht auf `master`, geht das nur
     von Hand bei Render.
   - **Ein echter Anruf wird nicht geprueft**, weder auf Staging noch danach. Ob
     Anrufe funktionieren, sagt ein gruener Lauf nicht.
   - **Laufende Anrufe:** Ein Anruf bricht den Deploy auch beim Umschalten
     (`update_in_progress`) nicht ab, kann aber gekappt werden: Die Produktion
     laeuft mit zwei Instanzen, #3375 (Anrufe ueberleben den Deploy ueber mehrere
     Instanzen) ist aber weiter offen.
   - **Website:** Sie geht immer auf den gewaehlten Commit, auch wenn sie vorher
     einen neueren hatte.
   - **Ersatz: Handstart bei Render.** Nur wenn GitHub ausfaellt oder `/healthz`
     der Produktion einen Schaden meldet und der Ablauf deshalb den laufenden
     Stand nicht lesen kann. Bei einem Schaden zuerst Schritt 6 erwaegen.
     Render-Dashboard -> `Hermes` -> "Manual Deploy" -> den Commit waehlen,
     danach ebenso `hermes-web`. Render prueft nichts davon: Selbst nachsehen,
     dass der Commit auf `master` steht (naechster Punkt), sein Staging-Lauf gruen
     war, er nicht aelter ist als die Produktion und keine Migration etwas
     loescht, das die laufende Version noch liest. Danach mit `/healthz` pruefen,
     dass die Produktion den Commit meldet, und die Probe aus
     `docs/RUNBOOK-AUTH-REVIEW.md` fahren.
   - **Nur von `master`:** In die Produktion (`Hermes` und `hermes-web`) geht
     nur ein Commit, der in `master` enthalten ist, auch wenn es eilt. `ausrollen`
     prueft das selbst. Render nimmt beim Handstart jeden Commit des Repos an,
     deshalb dort vorher pruefen:
     `git fetch origin && git merge-base --is-ancestor <Commit> origin/master && echo "auf master"`.
     Erscheint "auf master" nicht, geht der Commit nicht live.
     - Darf etwas auf `master` noch nicht sichtbar sein, steht es dort
       ausgeschaltet hinter einem Schalter. Er wird eingeschaltet, sobald es
       live darf, und entfaellt danach.
     - Ist etwas auf `master` kaputt, nimmt es ein Revert-PR zurueck
       (Schritt 6). Danach geht `master` live.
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
   Erst danach nach Schritt 4 ausrollen und genau diesen Commit eintragen.
6. **Rollback:**
   - **Vorher `ausrollen` anhalten:** Einen laufenden oder wartenden Lauf von
     `ausrollen` auf GitHub abbrechen. Einen schon beauftragten Deploy stoppt das
     nicht, deshalb bei Render nachsehen und ihn dort abbrechen. Das Abbrechen
     beendet auch die Nachschau. Laeuft nur noch der Job `nachschau`, muss
     niemand etwas abbrechen: Er aendert nichts an der Produktion.
   - Workflow `notfall` mit `zurueckrollen` (Anrufpause und Aufwecken wie im
     Workflow beschrieben), oder Render-Dashboard -> `Hermes` ->
     Deploys -> den frueheren Deploy waehlen -> "Rollback" -> "Rollback to
     this deploy" (Sekunden). Wie weit zurueck das geht, haengt am Tarif des
     Render-Workspace (https://render.com/docs/rollbacks). Render schaltet
     dabei Auto-Deploy ab; bei `Hermes` ist es ohnehin aus. Danach mit `/healthz` pruefen,
     welcher Commit in der Produktion laeuft.
   - **Danach wieder ausrollen:** Nach einem Rollback verlangt `ausrollen` einen
     eingetragenen Commit, und zwar den mit der Korrektur. Mit leerem Feld haelt
     er an, sonst ginge der kaputte Stand wieder live.
     Das gilt fuer einen Rollback von `Hermes` und von `hermes-web`, und zwar bis
     dort ein anderer Commit live ist. Denselben Stand neu auszuliefern hebt es
     nicht auf.
   - **Aeltester Stand:** Nicht vor `2539ee5a8` zurueckrollen, sonst koennen alle
     Gespraeche abbrechen. Grund: `docs/RUNBOOK-OUTBOUND.md`, "Ältere Stände in
     der Produktion".
   - **Rotes Ende trotz richtigem Stand:** Auf einem Ziel-Commit, der
     `OPENAI_TOKEN_GESETZT` in `scripts/probe-auth.sh` noch nicht kennt, endet
     `zurueckrollen` immer rot, weil die alte Probe bei
     `/.well-known/openai-apps-challenge` 404 erwartet. Das Protokoll nennt diese
     Ursache nicht. Dann `/healthz` pruefen und den Probeanruf selbst machen.
   - **Zahl der Instanzen:** Ein Rollback nimmt die Umgebungswerte des
     Ziel-Deploys, aber nicht dessen Instanzzahl. Fehlt dem Ziel-Deploy
     `QUEUE_BACKEND`, `Hermes` direkt danach im Render-Dashboard auf eine
     Instanz stellen ("Compute", "Manual Scaling"), auch nach dem Workflow
     `notfall`. Sonst hat jeder Server eine eigene Warteschlange im Speicher.
     Zurueck auf zwei geht es ueber "Einen Wert der Produktion aendern".
   - **Edge Caching:** Vor einem Rollback auf einen Stand ohne `no-store` bei
     404 zuerst ausschalten, siehe "Edge Caching bei Render".
   - Die Ursache mit `git revert` auf einem eigenen Branch per Pull Request
     beheben; der Revert geht denselben Weg wie oben. Die Korrektur geht mit
     dem naechsten Ausrollen in die Produktion.
   - **Vorfall anlegen:** Hat ein Mensch bestaetigt, dass der Fehler in der
     Produktion war, ein Issue mit der Vorlage "Vorfall" anlegen.
     `gh issue create` kennt das Formular nicht: Dort `--label vorfall` setzen
     und die vier Beschriftungen aus `.github/ISSUE_TEMPLATE/vorfall.yml`
     woertlich und in dieser Reihenfolge als `###`-Ueberschriften schreiben,
     unter leere Felder `_No response_` wie beim Formular. Nach der Reparatur
     ergaenzt die Sitzung, die repariert hat, beide PR-Nummern im Issue-Text:
     Sie ersetzt `_No response_` und laesst die Ueberschriften stehen. Den
     Verursacher belegt sie am Code; geht das nicht, traegt sie "unklar" ein,
     statt zu raten.
7. **Token wechseln** (`HERMES_DEPLOY_TOKEN`): neuen Wert an beiden Stellen
   eintragen (GitHub-Environment `produktion` und Render `Hermes`).
   Render uebernimmt den neuen Wert erst mit einem Deploy. Danach `ausrollen` mit dem Commit
   starten, den `/healthz` der Produktion gerade meldet; so kommt kein neuer
   Servercode live. Steht er nicht auf `master`, ihn von Hand im
   Render-Dashboard ausliefern. Bis dahin lehnt die
   Produktion die Anrufpause von `notfall` mit HTTP 401 ab.

## Abhaengigkeits-Updates (Issue #3458)

Zweck: npm-Pakete im Wurzelpaket und in `apps/web`, GitHub Actions und die
Node-Hauptversion werden erkannt und nach einer Wartezeit als PR geoeffnet.
Update-PRs werden nicht automatisch gemergt: Sie bleiben offen, bis Antonio sie
ansieht; GitHub fragt ihn ueber `.github/CODEOWNERS` als Pruefer an. Der Deploy geht den ueblichen Weg (`staging`, dann
`ausrollen`); es gibt keinen Sonderweg und keine neue Umgebungsvariable an Hermes.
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
Kommentar davor. Ohne Grund oder ohne gueltiges Datum wird der Test rot
(`test/sicherheit/abhaengigkeits-updates-wartezeiten.test.js`). Ist das Datum
vorbei, legt der taegliche Lauf `.github/workflows/wackler.yml` ein Issue an.

**Rueckgaengig machen.** Jeder Baustein dieser Automatik ist ein eigener
Merge-Commit; `git revert` des Commits als neuer PR nimmt ihn zurueck.

## Leitplanken

- Der Branch `staging` wird nicht mehr benutzt: keine Pushes, keine Merges
  von dort. Loeschen darf ihn nur Antonio, erst nachdem dieses Runbook auf
  `master` ist und das Website-Labor nachweislich aus `master` baut.
- Die Produktion bekommt nur einen Commit von `master` ("Ablauf", Schritt 4),
  dessen Staging-Lauf gruen war, ueber den Workflow `ausrollen`. Der Handstart im
  Render-Dashboard ist nur der Ersatz. Ein Deploy desselben Commits nach einem Token-Wechsel (Schritt 7) ist ebenso erlaubt: Render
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
  `preDeployCommand` lesen. Wertabweichungen meldet niemand automatisch.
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
  Live-Website erst mit dem naechsten Ausrollen live, auch ein Abhaengigkeits-Update
  oder dessen Ruecknahme. Stand und Ruecknahme: "Auto-Deploy bei Render".
- Welche Pfade bei Render keinen Bau ausloesen, steht in `render.yaml` unter
  `buildFilter` bei `Hermes` und `hermes-web`; die Liste ist
  `RENDER_AUSGENOMMENE_PFADE` in `tools/deploy-weg/einstellungen.mjs`, ein Test
  haelt beide gleich. Rueckname: den Eintrag in beiden streichen. Wird ein
  ausgenommener Pfad doch zur Laufzeit oder im Bau gelesen, geht eine
  Aenderung dort erst beim naechsten Bau aus anderem Anlass raus.
- CSP beachten: keine Inline-Skripte, kein `eval`. three.js/WebGL ist mit
  `script-src 'self'` kompatibel, solange alles gebundelt ist.
- `public/`-Assets werden nicht gehasht. Sie liegen bis zum naechsten Ausrollen
  bei Cloudflare, und der Browser fragt immer nach. Eine geaenderte Datei
  braucht deshalb keinen neuen Namen.
- Ein Standardwert steht nur im Code. In `render.yaml` steht nur, was bei
  Render gelten soll.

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
2. Den Workflow `ausrollen` mit dem im Labor geprueften Commit starten ("Ablauf",
   Schritt 4). Er bringt Server und Website zusammen live.

**Nur die Website von Hand**, wenn sie beim Ausrollen gescheitert ist oder GitHub
ausfaellt: Render-Dashboard -> `hermes-web` -> "Deploys" -> "Manual Deploy" -> "Deploy a
specific commit" und denselben Commit wie beim Server waehlen, nur von `master`
("Ablauf", Schritt 4).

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

## Edge Caching bei Render

Handschritt fuer Antonio: Cloudflare liefert die Dateien der Website selbst aus,
statt jede bei Hermes abzurufen: die unveraenderlichen unter `/_astro/` und
ebenso Bilder, Schriften und Symbole. HTML fragt es immer nach, und jede
Fehlerantwort ab 400 traegt `no-store`.

Render leert den Zwischenspeicher nach jedem erfolgreichen Ausrollen. Fuer einen
Rollback sagt Render das nicht zu: Danach pruefen, ob ein geaendertes Bild im
alten Stand ankommt, sonst den Zwischenspeicher im Render-Dashboard von Hand
leeren.

1. Erst einschalten, wenn die Produktion 404-Antworten mit `no-store` schickt.
   `curl -sI https://app.sundartha.com/_astro/fehlt.js` zeigt dann 404 und
   `cache-control: no-store`. Ohne diese Kopfzeile speichert Cloudflare eine 404
   drei Minuten lang. Beim Ausrollen laufen alter und neuer Stand kurz
   nebeneinander: Fragt jemand den alten nach einer neuen Datei, bekaemen alle in
   der Naehe so lange eine kaputte Seite.
2. Render-Dashboard -> `Hermes` -> Settings -> Edge Caching -> Cacheable File
   Types: "Common static files". Nicht "All files", das speichert auch
   dynamische Antworten ohne `Cache-Control`, zum Beispiel `/healthz`.

Die Einstellung steht nicht in `render.yaml`, weil Render dafuer kein Feld
beschreibt (https://render.com/docs/blueprint-spec).

**Ruecknahme:** Cacheable File Types auf "None" stellen, auch vor einem Rollback
auf einen Stand, der 404 noch ohne `no-store` schickt.

Quelle: https://render.com/docs/web-service-caching

## Blueprint einmal verbinden

Handschritt fuer Antonio, einmalig: `render.yaml` wird als Blueprint mit den
bestehenden Diensten `Hermes`, `hermes-web` und der Datenbank `hermes-db`
verbunden. Nicht ueber das Dashboard verbinden, das legt bei gleichen Namen neue
Dienste an. Befehle und Verhalten: https://render.com/docs/cli-reference

1. Anlegen. Das zeigt nur den Plan und wendet nichts an:
   `render blueprints create --repo https://github.com/sundartha/hermes --branch master --existing-resources adopt --auto-sync=false`
   Die Blueprint-ID (`exs-...`) aus der Ausgabe notieren. `create` nur dieses eine
   Mal ausfuehren.
2. Den Plan lesen. `adopt` gleicht Bestehendes an die Datei an
   (https://render.com/docs/infrastructure-as-code).
   - Ein neuer Dienst oder eine neue Datenbank: nie freigeben, sondern klaeren.
   - Aenderungen an `Hermes`: Welche erwartet sind und was vor der Freigabe von
     Hand einzutragen ist, steht in "Einen Wert der Produktion aendern", Schritt
     3 und 4. Jede andere nicht freigeben, sondern klaeren.
   - Aenderungen an `hermes-db`: Erwartet ist nur, dass der Verbindungsverteiler
     angeht (`connectionPool: pgbouncer`). Das startet die Datenbank neu, deshalb
     nur nach "Verbindungsverteiler einschalten" freigeben. Jede andere nicht
     freigeben, sondern klaeren.
   - Aenderungen an `hermes-web`: Erwartet sind nur die Regeln aus
     "Weiterleitungen der Website einschalten". Jede andere nicht freigeben,
     sondern klaeren.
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
   - Der in Schritt 4 notierte Commit: `Hermes` wurde nicht neu ausgeliefert.
     Neue Werte wirken erst mit einem Deploy, deshalb den in Staging geprueften
     Commit sofort nach "Ablauf", Schritt 4, ausliefern. Startet er nicht, laeuft
     der alte Stand mit zwei Instanzen weiter: Fehlt ihm `QUEUE_BACKEND`, gilt
     "Zahl der Instanzen" aus "Ablauf", Schritt 6.
   - Der in Staging gepruefte Commit: in Ordnung.
   - Nur bei einem dritten Commit gilt "Ablauf", Schritt 6 (Rollback).

Ein Plan, der nicht innerhalb von 24 Stunden freigegeben wird, verfaellt. Nach
einem verfallenen oder nicht freigegebenen Plan `create` nicht wiederholen,
sondern mit `render blueprints plan <Blueprint-ID>` einen neuen Plan holen und
wieder ab Schritt 2 vorgehen.

### Einen Wert der Produktion aendern

Gilt, sobald der Blueprint verbunden ist. Fuer die Produktion gilt
`render.yaml`. Auto Sync ist aus, ein Merge allein aendert bei Render nichts.

1. Pull Request an `render.yaml`, Merge, danach ein gruener Handstart-Lauf von
   `staging` fuer die Spitze von `master`.
2. `render blueprints plan <Blueprint-ID>` holt den Plan und wendet nichts an.
3. Den Plan lesen. Bei `Hermes` ist nur erwartet, was dieser Diff zeigt, mit
   genau dem Wert aus der Datei:
   `git diff <Commit aus /healthz der Produktion> origin/master -- render.yaml`
   Bei `hermes-web` sind nur die Regeln aus "Weiterleitungen der Website
   einschalten" erwartet. Alles andere klaeren. Zeigt der Plan weniger als
   erwartet, ist das in Ordnung: Dann steht der Wert schon bei Render. Zeigt der
   Plan `connectionPool` oder `DATABASE_POOLER_URL`, schaltet die Freigabe den Verbindungsverteiler mit ein,
   auch wenn es um einen anderen Wert geht: nur nach "Verbindungsverteiler
   einschalten" freigeben. Eilt der andere Wert, ihn bis dahin von Hand im
   Render-Dashboard setzen und ausliefern.
4. Zeigt der Diff neue Namen mit `sync: false`, vor der Freigabe bei `Hermes`
   nachsehen, ob sie gesetzt sind, und fehlende von Hand eintragen. Render
   uebernimmt solche Eintraege bei bestehenden Diensten nicht. Zeigt der Plan
   `OUTBOUND_WEG`, erst nach den Schritten 1 bis 3 aus
   `docs/RUNBOOK-OUTBOUND.md`, "Anrufweg umstellen", freigeben, auch wenn es um
   einen anderen Wert geht. Sonst startet kein ausgehender Anruf.
5. Freigeben und pruefen wie in "Blueprint einmal verbinden", Schritt 3 bis 5.

Ein Eintrag, der aus der Datei gestrichen wird, bleibt bei Render bestehen: nach
dem Merge auch im Render-Dashboard loeschen und ausliefern.

Ein Wert, der in `render.yaml` steht und im Render-Dashboard von Hand geaendert
wird, ist nur ein Notbehelf: Der naechste Sync ueberschreibt ihn.

### Blueprint fuer Staging

Handschritt fuer Antonio, einmalig: `render-staging.yaml` ist ein eigener
Blueprint fuer `hermes-staging`, `hermes-web-staging` und `hermes-ersatz`,
damit eine Aenderung an Staging nie im Plan der Produktion landet. Anlegen:
`render blueprints create --name hermes-staging --path render-staging.yaml --repo https://github.com/sundartha/hermes --branch master --existing-resources adopt --auto-sync=false`

Dann den Plan lesen. Erwartet ist nur, was davon bei Render noch fehlt:

- Verbindungsverteiler: `connectionPool: pgbouncer` an der Datenbank
  `hermes-staging-db-last` und `DATABASE_POOLER_URL` an `hermes-staging`. Zeigt der
  Plan eines davon, nur nach "Verbindungsverteiler einschalten" freigeben.
- An `hermes-web-staging` die Regeln aus "Weiterleitungen der Website
  einschalten".

Zeigt der Plan einen neuen Dienst, eine neue Datenbank oder irgendeine andere
Aenderung, nicht freigeben, sondern klaeren: Render ordnet nach Namen zu, und eine neue Datenbank
kostet Geld. `manual-env-vars` pruefen wie in "Blueprint einmal
verbinden", Schritt 3, `approve` erst nach geprueftem Plan, und der Plan verfaellt nach 24
Stunden. Schritt 4 und 5 von dort gelten fuer Staging so:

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
- Vor jeder Freigabe muss der Plan bis auf die oben erwarteten Aenderungen ohne
  geaenderte Werte sein. Weicht ein Wert
  ab, weil er bei Render inzwischen anders steht, zuerst die Datei per Pull
  Request nachziehen.

### Weiterleitungen der Website einschalten

Handschritt fuer Antonio, zuerst auf Staging, dann in der Produktion. Die Website
leitet Adressen ohne Schraegstrich am Ende auf die mit Schraegstrich, zum Beispiel
`/datenschutz` auf `/datenschutz/`. Der Merge schaltet das nicht ein.

**Erwartet im Plan** an `hermes-web` und `hermes-web-staging`: neue Regeln unter
`routes` mit `type: redirect`, die genau so in `render.yaml` oder
`render-staging.yaml` stehen und deren Ziel die eigene Adresse mit Schraegstrich
ist. Die Regeln `/app/*` und `/auth/*` von `hermes-web` bleiben unveraendert. Alles
andere an den beiden Websites nicht freigeben, sondern klaeren.

Es gibt zwei Wege:

- **Mit Blueprint:** Staging nach "Blueprint fuer Staging", Produktion nach "Einen
  Wert der Produktion aendern". Die Freigabe gilt fuer den ganzen Plan: Zeigt er
  auch `connectionPool` oder `DATABASE_POOLER_URL`, startet sie die Datenbank neu.
  Dann nur nach "Verbindungsverteiler einschalten" freigeben oder den zweiten Weg
  nehmen.
- **Von Hand:** Im Render-Dashboard bei der Website unter "Redirects/Rewrites" jede
  fehlende Regel aus der Datei als "Redirect" eintragen. Das beruehrt weder
  Datenbank noch Anrufe.

Danach messen, zuerst auf Staging:

- `curl -sSI https://hermes-web-staging.onrender.com/datenschutz`: 301 auf
  `/datenschutz/`
- `curl -sSI https://hermes-web-staging.onrender.com/datenschutz/`: 200, keine
  Schleife

Erst wenn beides stimmt, die Produktion einschalten und dasselbe auf
`https://sundartha.com` messen. Stimmt es nicht, die neuen Regeln im
Render-Dashboard loeschen und bis zu einem Pull Request, der sie aus der Datei
nimmt, nichts freigeben.

Quelle: https://render.com/docs/redirects-rewrites

## Verbindungsverteiler einschalten

Handschritt nur fuer Antonio, zuerst auf Staging, dann in der Produktion. Der
Verbindungsverteiler (PgBouncer von Render, ohne Aufpreis) leiht jeder Transaktion
eine Datenbankverbindung, statt dass jeder Server seine eigenen haelt. Beide
Blueprints tragen ihn ein, aber der Merge schaltet nichts ein: Das tut erst die
Freigabe. Quelle: https://render.com/docs/postgresql-connection-pooling

**Was die Freigabe ausloest:** Render startet die Datenbank neu. Sie ist einige
Minuten nicht erreichbar, solange funktionieren weder Anrufe noch Web noch MCP,
und laufende Gespraeche koennen abbrechen.

### Vorher klaeren

- **Wartezeit:** Beim Render-Support nach `query_wait_timeout` fragen, die Doku
  nennt den Wert nicht (Standard von PgBouncer: 120 Sekunden). So lange kann ein
  Anrufstart haengen, wenn alle Verbindungen des Verteilers belegt sind.
- **Zahl der Server:** Der Verteiler haelt hoechstens `max_connections` minus 10
  Verbindungen, bei 100 also 90. Ein Server oeffnet hoechstens 20, vier also 80.
  Beim Ausrollen laufen kurz alte und neue Server nebeneinander und zaehlen beide.
  Bevor mehr als vier laufen, braucht das Warten auf eine Verbindung eine Grenze in
  Hermes.
- **Form der Adresse:** `DATABASE_URL` nennt Rechnername und Port in der ueblichen
  Form `postgres://nutzer:kennwort@rechner:5432/datenbank`, nicht als `?host=` oder
  `?port=`. Hermes nimmt aus `DATABASE_POOLER_URL` nur den Port, alles andere aus
  `DATABASE_URL`. Sonst umgeht es den Verteiler oder startet nicht.

### Staging

1. `/healthz` von Staging meldet einen Commit, der `4e7f91e5b` (#10430) enthaelt:
   `git merge-base --is-ancestor 4e7f91e5b <Commit>` endet ohne Fehler. Aeltere
   Staende kennen den Verteiler nicht.
2. Im Render-Dashboard den Rechnernamen in `DATABASE_URL` von `hermes-staging` mit
   dem der Datenbank `hermes-staging-db-last` vergleichen. Sind sie verschieden,
   nicht freigeben: Dann benutzt Staging eine andere Datenbank.
3. "Blueprint fuer Staging" gehen: beim ersten Mal anlegen, danach nur einen neuen
   Plan holen. Freigeben, wenn der Plan nur die dort erwarteten Aenderungen
   zeigt.
4. Warten, bis die Datenbank wieder laeuft. Dann den Commit aus Schritt 1 im
   Render-Dashboard ausliefern, auch wenn der Sync schon ausgeliefert hat: Der
   Deploy kann in den Neustart der Datenbank gefallen und gescheitert sein.
5. Im Render-Dashboard -> `hermes-staging` -> "Shell" pruefen, im Projektordner:

   ```bash
   node --input-type=module -e '
   import pg from "pg";
   import { laufendeAdresse } from "./src/utils/pg-pool.ts";
   const normal = laufendeAdresse({ databaseUrl: process.env.DATABASE_URL, poolerUrl: process.env.DATABASE_POOLER_URL });
   const last = new URL(normal);
   last.pathname = "/hermes_last";
   for (const adresse of [normal, last.href]) {
     const verbindung = new pg.Client({ connectionString: adresse });
     try {
       await verbindung.connect();
       const { rows } = await verbindung.query("SELECT current_database() AS datenbank, current_setting($1) AS frist", ["statement_timeout"]);
       console.log(new URL(adresse).port, rows[0].datenbank, rows[0].frist);
     } catch (fehler) {
       console.log(new URL(adresse).port, "Fehler:", fehler.message);
     }
     await verbindung.end().catch(() => {});
   }'
   ```

   Die erste Zeile muss `6432`, die Datenbank von Staging und `30s` nennen. Bei
   `5432` fehlt `DATABASE_POOLER_URL`. Die zweite muss `6432 hermes_last` nennen,
   die Frist zaehlt dort nicht. Gibt es `hermes_last` gerade nicht, legt der Ablauf
   "Lasttest" sie an, dann wiederholen. Ein Fehler in einer Zeile heisst: Rolle oder
   Datenbank ist ueber den Verteiler nicht erreichbar. Zurueck nach "Rueckweg" und
   klaeren.
6. Den Handstart-Lauf von `staging` abwarten, bis er gruen ist, einen Testanruf
   machen und das Gate aus `docs/RELEASE-GATE-killer-test.md` bestehen: Es prueft
   hinter dem echten Verteiler, dass kein Kunde Daten eines anderen sieht.

### Produktion

Erst, wenn Staging alle Schritte bestanden hat. Ab Schritt 2 sind ausgehende Anrufe
pausiert, und die Pause uebersteht jeden Deploy: Auch ein Abbruch endet erst, wenn sie
wieder freigegeben sind. Scheitert nach der Freigabe in Schritt 3 etwas, weiter mit
"Rueckweg".

1. Zuerst den Code ohne Verteiler ausrollen: Die Produktion meldet unter `/healthz`
   einen Commit, der `4e7f91e5b` enthaelt. Er kommt ueber "Ablauf", Schritt 4,
   hinein. Damit steht auch die Abfragefrist von 30 Sekunden schon an der
   Datenbankrolle.
2. Eine ruhige Zeit waehlen und den Workflow `notfall` mit `anrufe-pausieren`
   starten. Er haelt nur neue ausgehende Anrufe an, eingehende scheitern waehrend
   des Neustarts.
3. "Einen Wert der Produktion aendern", Schritt 2 bis 5, gehen. An `hermes-db` darf
   der Plan nur `connectionPool` zeigen, an `Hermes` zusaetzlich
   `DATABASE_POOLER_URL` aus dieser Datenbank, an `hermes-web` nur die Regeln aus
   "Weiterleitungen der Website einschalten", und die erst, wenn sie auf Staging
   gemessen sind. Zeigt er etwas anderes, nicht freigeben und mit Schritt 6 die
   Anrufe wieder freigeben.
4. Warten, bis die Datenbank wieder laeuft, und denselben Commit noch einmal
   ausliefern, wie auf Staging in Schritt 4.
5. Den Befehl aus Staging, Schritt 5, in der Shell von `Hermes` ausfuehren. Nur die
   erste Zeile zaehlt, `hermes_last` gibt es in der Produktion nicht.
6. `notfall` mit `anrufe-freigeben` starten und einen Testanruf machen.

### Rueckweg

1. **Sofort:** Im Render-Dashboard `DATABASE_POOLER_URL` am Dienst leeren und den
   laufenden Commit neu ausliefern. Hermes spricht dann wieder direkt mit der
   Datenbank, sie startet dafuer nicht neu. Ohne Verteiler duerfen hoechstens drei
   Server laufen, bei mehr zuerst auf drei verringern.
2. **Gleich danach:** Warten, bis `/healthz` gesund ist. In der Produktion dann
   `notfall` mit `anrufe-freigeben` starten und einen Testanruf machen, sonst bleiben
   alle ausgehenden Anrufe gesperrt.
3. **Nach jedem Rollback:** Er nimmt die Umgebungswerte des Ziel-Deploys und kann den
   Verteiler so wieder einschalten. `DATABASE_POOLER_URL` pruefen, bei Bedarf wieder
   leeren und neu ausliefern.
4. **Dauerhaft:** Der naechste Sync setzt den geleerten Wert wieder. Bis zu einem
   Pull Request deshalb nichts freigeben. Der Pull Request streicht
   `DATABASE_POOLER_URL` aus dem Blueprint und setzt `connectionPool: none` an der
   Datenbank. `connectionPool` nur zu streichen schaltet nichts aus, Render behaelt
   dann den alten Stand. Die Tests `test/start/blueprint-wie-bei-render.test.js` und
   `test/start/staging-blueprint-getrennt.test.js` gehen mit. Die Freigabe aendert
   die Datenbank, wieder mit einem Neustart rechnen. In der Produktion deshalb wie beim
   Einschalten vorher die Anrufe pausieren, nach dem Neustart den laufenden Commit neu
   ausliefern und, sobald `/healthz` gesund ist, die Anrufe freigeben und einen
   Testanruf machen.

## Roter Staging-Nachtlauf im Slack-Kanal

Ist der Nachtlauf (`.github/workflows/staging.yml`) rot, schreibt der Schritt „Roten Nachtlauf melden“ zusätzlich zum Issue eine Nachricht an den Slack-Eingang aus dem Secret `SLACK_ALERT_URL` (Kanal #hermes-betrieb) und, freiwillig als zweiten Weg, einen Vorfall an den Better-Stack-Eingang aus `BETTER_STACK_ALERT_URL`. Den Slack-Webhook legen Antonio oder Jonas in den GitHub-Secrets an, nicht der Agent. Der Schritt „Roten Staging-Deploy melden“ meldet auf denselben Wegen. Fehlt ein Secret, überspringt der Schritt diesen Weg und sagt das im Lauf. Wurde das Issue „Staging-Nachtlauf rot“ vor weniger als 60 Minuten zuletzt geändert, geht auf keinem Weg eine zweite Meldung raus (Quelle: `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`). Nimmt ein Weg nicht an, bleibt der Lauf wie er ist. Erster Schritt: den verlinkten Lauf öffnen.

Meldet eine Statusseite von Telnyx oder ElevenLabs gerade eine Störung, steht in der Meldung zusätzlich die Zeile „Anbieter meldet gerade Störung: <Anbieter>“. Das ist nur ein Hinweis für die Ursachensuche: Er löst keine Meldung aus, ändert weder Entprellung noch Issue, und eine nicht erreichbare Statusseite lässt die Zeile weg. Adressen und Stufen stehen in `tools/deploy-weg/einstellungen.mjs` (`anbieterStatusBauen`) und `tools/deploy-weg/netz.mjs` (`anbieterStoerungen`).

Ein roter Staging-Deploy-Lauf (Ereignis `push` nach master; der Push-Lauf deployt und prüft Staging) meldet genauso über den Schritt „Roten Staging-Deploy melden“: Issue „Staging-Deploy rot“, Vorfall `deploy-staging`, entprellt je Stunde über `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`. Das Issue bleibt offen, auch wenn der nächste Lauf grün wird; schließen tut es der Mensch nach der Ursache.

## Prüfung der Prüfung

Im Zeitplan-Lauf des Jobs `staging` (`.github/workflows/staging.yml`, Schritt „Prüfung der Prüfung (monatlich)“, direkt vor „Heartbeat Nachtlauf“) läuft am Monatsersten (UTC) je Schicht eine absichtlich rote Bedingung und meldet eine als „Probe, kein echter Fehler“ gekennzeichnete Nachricht über `SLACK_ALERT_URL`; die Schichten stehen in `SCHICHTEN` in `tools/deploy-weg/hoertest.mjs` (`monatspruefung`), ein Anruf wird dabei nicht ausgelöst. Je Schicht steht die Zeile „Zeit bis Alarm Schicht <n>: <ms> ms“ im Log und in der Schritt-Zusammenfassung. Wird eine Schicht unter der roten Bedingung nicht rot, antwortet Slack nicht mit 2xx oder fehlt `SLACK_ALERT_URL`, endet der Schritt rot; dann läuft „Heartbeat Nachtlauf“ nicht, und die Better-Stack-Überwachung meldet den fehlenden Heartbeat. An allen anderen Tagen steht „übersprungen (nicht der Monatserste)“ im Log.

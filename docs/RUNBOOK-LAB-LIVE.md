# RUNBOOK: Lab -> Live (Gateway `vodafone-agent` und Website `apps/web`)

Zweck: Jede Aenderung geht ueber einen Pull Request auf `master`. Nach dem
Merge prueft der Workflow `staging` den Staging-Dienst; die Produktion
bekommt einen Commit per Handstart im Render-Dashboard, nachdem der
`staging`-Lauf dieses Commits gruen war. Der Branch `staging` wird nicht mehr
benutzt.

## Services (Render)

| Rolle | Service | Quelle | Deploy |
|---|---|---|---|
| Staging (Gateway) | `hermes-staging` (Render Free) | `master` | gebaut vom Workflow `staging` ueber die Render-API (`staging-bauen` in `tools/deploy-weg.mjs`); bei Render steht der Dienst noch auf Auto-Deploy `commit` ("On Commit", Stand 2026-11-29) und baut auch selbst, bis Antonio oder Jonas das mit `staging-autodeploy` umstellen ("Auto-Deploy bei Render") |
| Produktion (Gateway) | `vodafone-agent` (srv-d8m0fhflk1mc73bno570, Render Free) | `master` | nur per Handstart des Commits im Render-Dashboard nach gruenem `staging`-Lauf (Auto-Deploy bei Render aus) |
| Labor (Website) | `hermes-web-staging` (srv-d93r4jnlk1mc739s504g) | `master` | wie `hermes-staging`: gebaut vom Workflow `staging` |
| Website live | `hermes-web` (srv-d8tbfghkh4rs73bs63pg) | `master` | nur per Handstart im Render-Dashboard; Auto-Deploy aus (`autoDeploy` in `render.yaml`, dazu der Handgriff unter "Auto-Deploy bei Render") |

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
Umgebungsvariable beim Render-Dienst `vodafone-agent`. Fehlt es auf dem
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
   oder Label ist derzeit nicht noetig ("Freigabe-Pruefung" und
   "Testschutz" sind voruebergehend keine Pflicht-Checks).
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
   `staging`-Lauf fuer genau diesen Commit startet der Deploy von Hand im
   Render-Dashboard -> `vodafone-agent` -> "Manual Deploy" -> den Commit
   waehlen. Danach mit `/healthz` pruefen, dass die Produktion den Commit
   meldet. Ein laufender Anruf bricht den Deploy auch beim Umschalten
   (`update_in_progress`) nicht ab, wird aber gekappt: #3375 (Anrufe
   ueberleben den Deploy ueber mehrere Instanzen) ist offen, die Produktion
   laeuft mit einer Instanz.
   - **Aufwachen:** `vodafone-agent` und `hermes-staging` laufen auf Render
     Free und schlafen nach 15 Minuten ohne Verkehr ein; das Aufwachen
     dauert etwa eine Minute, solange zeigt Render eine Ladeseite. Der
     Workflow `notfall` weckt die Produktion vor jeder Abfrage: `/healthz`
     mit 90 Sekunden Frist, alle 20 Sekunden erneut, hoechstens 5 Minuten.
     Wach ist sie erst, wenn `/healthz` mit HTTP 200 als JSON einen
     40-stelligen Commit meldet; die Ladeseite zaehlt nicht. Staging weckt
     die bestehende Warteschleife aus Schritt 3 mit.
5. **Hoertest:** Aendert ein Deploy den Prompt, die Sprach-Bausteine oder die
   Agent-Vorlage, vorher einen Testanruf ueber Staging machen: klingt der
   Agent richtig, sagt er das Richtige, in der richtigen Sprache und Stimme?
   Erst danach den Handstart aus Schritt 4.
6. **Rollback:**
   - Workflow `notfall` mit `zurueckrollen` (Anrufpause und Aufwecken wie im
     Workflow beschrieben), oder Render-Dashboard -> `vodafone-agent` ->
     Deploys -> den frueheren Deploy waehlen -> "Rollback" -> "Rollback to
     this deploy" (Sekunden). Auf Render Free geht das nur zu einem der zwei
     letzten Deploys. Render schaltet dabei Auto-Deploy ab; bei
     `vodafone-agent` ist es ohnehin aus. Danach mit `/healthz` pruefen,
     welcher Commit in der Produktion laeuft.
   - Die Ursache mit `git revert` auf einem eigenen Branch per Pull Request
     beheben; der Revert geht denselben Weg wie oben. Die Korrektur geht mit
     dem naechsten Handstart in die Produktion.
7. **Token wechseln** (`HERMES_DEPLOY_TOKEN`): neuen Wert an beiden Stellen
   eintragen (GitHub-Environment `produktion` und Render `vodafone-agent`).
   Render uebernimmt den neuen Wert erst mit einem Deploy. Danach deployt Antonio den Commit, den
   `/healthz` der Produktion gerade meldet, einmal von Hand im
   Render-Dashboard; so kommt kein neuer Code live. Bis dahin lehnt die
   Produktion die Anrufpause von `notfall` mit HTTP 401 ab.

## Abhaengigkeits-Updates (automatisch, Issue #3458)

Zweck: npm-Pakete im Wurzelpaket und in `apps/web`, GitHub Actions und die
Node-Hauptversion werden erkannt, nach einer Wartezeit geprueft und bei Gruen
gemergt. Der Deploy geht den ueblichen Weg (`staging`, dann Handstart der
Produktion); es gibt keinen Sonderweg und keine neue Umgebungsvariable an Hermes.
Keine Pruefung wird dafuer gelockert.

**Regeln je Art.** Die Art eines Update-PRs bestimmt
`updateArtBestimmen` in `tools/mutation-laeufe.mjs`. Bei mehreren Paketen in
einem PR gewinnt die hoechste Art; ein Sammel-PR mit einem Major gilt als
`major`.

| Art | Wartezeit (Quelle) | Urteil und Merge |
|---|---|---|
| `patch` | `.github/dependabot.yml` (`cooldown`), Mindestalter in `tools/freigabe.mjs` | automatisch bei Gruen |
| `minor` | wie `patch` | Prueferurteil mit Changelog-Auszug, dann automatisch bei Gruen |
| `major` | wie `patch`, ein PR je Major | Prueferurteil mit Migrationspruefung muss PASS sein, dann automatisch bei Gruen |
| `actions` | `.github/dependabot.yml` (`github-actions`), Mindestalter `ACTIONS_WARTE_TAGE` in `tools/freigabe.mjs` | wie `patch`; ein Sprung der Hauptversion zaehlt als `major` |
| `node-hauptversion` | erst ab Active LTS plus Frist, `tools/freigabe.mjs` und `tools/mutation-laeufe.mjs`; als Node-Hauptversion zählt nur ein Wechsel der Laufzeit (`.nvmrc`, `.node-version`, `engines`, `NODE_VERSION` in `render.yaml`, ein Job oder eine Action, die von der Laufzeit-Hauptversion weggeht, auch über die Vorgabe von `node-npm-ci`), Probe-Läufe mit anderen Versionen zählen nicht; bei einer Datei mit Anker, Alias, Tag, Job-Id in Anführungszeichen oder `---` verlangt jede Änderung außerhalb von Kommentaren und Blocktexten das Ja (Quelle: `tools/freigabe.mjs`) | PASS und das Ja von Antonio20045 am PR mit dem Text aus `NODE_JA_TEXT` (`tools/mutation-laeufe.mjs`), Label `node-hauptversion` |
| `sicherheit` | keine Wartezeit in der Merge-Queue (`ersterFix` in `tools/freigabe.mjs`, nur npm); das Mindestalter aus `tools/lockfile-alter.mjs` (SG-19) gilt trotzdem, fuer einen juengeren npm-Fix geht nur ein Eintrag in `tools/basis/lieferkette-ausnahmen.json`; Actions-Fixe warten wie `actions` | Prueferurteil, bei einem Major mit Migrationspruefung, dann automatisch bei Gruen |

**Sicherheitsfix vor Ablauf des Mindestalters.** Ein bestaetigter npm-Fix, der
juenger ist als das Mindestalter, braucht einen eigenen PR mit dem Eintrag
`{ "name", "version" }` in `tools/basis/lieferkette-ausnahmen.json`. Die
Advisory-Nummer (GHSA oder CVE) steht im PR-Text; der PR geht durch die normale
Pflicht-CI und das Urteil, es gibt keinen Schalter. Ein Folge-PR entfernt den
Eintrag, sobald das Mindestalter erreicht ist. Fuer Actions gibt es keinen
Ausnahmeweg; sie bleiben bei `ACTIONS_WARTE_TAGE` in `tools/freigabe.mjs`.

Die Werte der Wartezeiten stehen nur in ihren Quellen. Gleichzeitig laeuft
hoechstens ein Update-PR in der Merge-Queue, und solange ein offener PR
dieselbe `package.json` aendert, wird kein Update gemergt.

**Not-Aus.** Das Label `updates-pausiert` auf einem offenen Issue oder PR des
Repos stoppt Auto-Merge sofort, auch fuer
Sicherheitsupdates und Node mit Ja. Ist das Label nicht abfragbar, gilt ein
Update nicht als frei. Eine reine Versions-Ruecknahme (jedes geaenderte
Paket auf eine kleinere Version, keine Erhoehung, keine Node-Aenderung) ist
ausgenommen; die Regel steht in `tools/freigabe.mjs` (`istReineRuecknahme`),
erkannt wird sie nur am Diff, nie an Zweigname oder Titel. Zwei Grenzen: Dependabot oeffnet trotz Label weiter
PRs und verbraucht CI. Ein Update, dessen Freigabe-Pruefung vor dem Setzen des
Labels gruen war, kann noch aus der Queue landen. Dependabot stoppt ein PR, der
in allen drei Bloecken von `.github/dependabot.yml` (npm `/`, npm `/apps/web`,
`github-actions`) `open-pull-requests-limit: 0` setzt. Wieder frei: Label
entfernen.

**Sperrliste.** Ein Paket mit bekannter Unvertraeglichkeit steht in
`.github/dependabot.yml` unter `ignore`, mit `Grund:` und `Ablauf:` im
Kommentar davor. Ohne Grund oder mit abgelaufenem Datum wird der Test rot
(`test/sicherheit/abhaengigkeits-updates-wartezeiten.test.js`).

**Rueckgaengig machen.** Jeder Baustein dieser Automatik ist ein eigener
Merge-Commit; `git revert` des Commits als neuer PR nimmt ihn zurueck.

**Beleg.** Die Gesamtprobe `test/werkzeuge/update-automatik-runbook.test.js`
nennt je Zeile oben die Tests, die sie belegen.

## Leitplanken

- Der Branch `staging` wird nicht mehr benutzt: keine Pushes, keine Merges
  von dort. Loeschen darf ihn nur Antonio, erst nachdem dieses Runbook auf
  `master` ist und das Website-Labor nachweislich aus `master` baut.
- Die Produktion bekommt nur einen Commit, dessen Push-Lauf `staging` gruen
  war, per Handstart im Render-Dashboard. Ein Deploy desselben Commits von
  Hand nach einem Token-Wechsel (Schritt 7) ist ebenso erlaubt: Render
  uebernimmt den neuen Wert erst mit einem Deploy, bis dahin lehnt die
  Produktion die Anrufpause von `notfall` ab.
- Ein Push des Agenten (`npm run elevenlabs:push`) wirkt sofort und
  unabhaengig vom Deploy; den Live-Agenten im ElevenLabs-Konto vergleicht
  `npm run elevenlabs:drift`.
- Agent-Konfiguration beim Deploy: Der `preDeployCommand` jedes Render-Dienstes
  ist der Befehl `elevenlabs:push` aus `package.json` mit `--ausfuehren`. Jeder
  Dienst schreibt mit seinem `ELEVENLABS_API_KEY` nur auf den Agenten aus
  seiner eigenen `ELEVENLABS_AGENT_ID`; ohne diese Variable bricht der Befehl
  ab, und bei roter Ruecklese (Exit 1) scheitert der Deploy. Handaenderungen an
  Feldern, die die Vorlage besitzt, werden so beim naechsten Deploy
  zurueckgedreht. Den `preDeployCommand` setzen Antonio oder Jonas im
  Render-Dashboard (Staging zuerst, nach gruenem Staging-Deploy Live).
- Render Free: 750 Free-Stunden je Workspace und Monat; danach setzt Render
  alle Free-Dienste bis Monatsende aus, und `staging` endet rot.
- Bekannte Luecke: der Deploy fragt nicht nach laufenden Anrufen; ein Anruf
  kann also jederzeit beim Umschalten laufen. Der alte Prozess wartet beim Beenden hoechstens
  die Gesamtfrist `SHUTDOWN_DRAIN_TIMEOUT_MS` (Wert in `render.yaml`) und
  fuehrt Anrufe nicht zu Ende. Er wartet zuerst auf offene Anfragen, danach
  laeuft der letzte Flush des Speichers; laeuft die Gesamtfrist ab, endet der
  Prozess mit Exit `1` und einer Logzeile. Preis: Anbieter koennen waehrend
  des Stoppens bis zum Ablauf der Gesamtfrist `503` sehen.
- Notaus: erster Schritt ist `POST /intern/anrufpause`, damit keine neuen
  Anrufe ausgeloest werden; erst danach Dienst stoppen oder Schalter setzen.
- `hermes-web` baut nicht bei jedem Merge: eine Aenderung unter `apps/web/`
  geht auf der Live-Website erst mit einem Handstart live, auch ein
  Abhaengigkeits-Update oder dessen Ruecknahme. Stand, Handgriff und Ruecknahme: "Auto-Deploy bei Render".
- Welche Pfade bei Render keinen Bau ausloesen, steht in `render.yaml` unter
  `buildFilter` bei `vodafone-agent` und `hermes-web`; die Liste ist
  `RENDER_AUSGENOMMENE_PFADE` in `tools/deploy-weg/einstellungen.mjs`, ein Test
  haelt beide gleich. Rueckname: den Eintrag in beiden streichen. Wird ein
  ausgenommener Pfad doch zur Laufzeit oder im Bau gelesen, geht eine
  Aenderung dort erst beim naechsten Bau aus anderem Anlass raus.
- CSP beachten: keine Inline-Skripte, kein `eval`. three.js/WebGL ist mit
  `script-src 'self'` kompatibel, solange alles gebundelt ist.
- `public/`-Assets werden nicht gehasht: bei Aenderungen Dateinamen
  versionieren und pfadgenaue Cache-Header mitziehen (Muster: Hero-Video
  in render.yaml).

## Staging gegen Live vergleichen

`npm run staging-live-vergleich < <Eingabedatei>` (`scripts/staging-live-vergleich.mjs`) fragt beide Seiten nur lesend ab und nennt je Abweichung eine Zeile mit dem Wert links und rechts. Die Eingabe ist JSON auf der Standardeingabe; welche Angaben je Seite noetig sind und welche freiwillig, steht in `einstellung`, `agentAngaben` und `vergleicheUmgebungen` im Skript. Fuer die Agent-Felder braucht der Befehl zusaetzlich den ElevenLabs-Schluessel (Quelle: `schluesselFehlt` in `scripts/lib/elevenlabs-agent-lesen.mjs`). Die Bedeutung der Exit-Codes steht in den `EXIT_`-Konstanten des Skripts. Die Eingabedatei enthaelt Zugangsdaten: ausserhalb des Repos ablegen und nach dem Lauf loeschen.

Die Begruessung ist kein Wert je Umgebung: ihr gesprochener Text kommt auf beiden Seiten aus `src/i18n/eroeffnung.ts` und `src/i18n/locales.ts`. Die Begruessungsversion, die der Befehl je Seite in einer eigenen Zeile ausgibt, ist die Konfigurationsversion des ElevenLabs-Agenten der jeweiligen Seite (`version` in `agentBild` im Skript). Sie wird nur angezeigt und geht nicht in den Exit-Code ein, weil Staging und Live verschiedene Agenten mit verschiedenen Kennungen sind.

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
es wieder da ist, ist auch fuer `vodafone-agent` kein Bau zu erwarten.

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

**Handgriff noetig.** `autoDeploy` bei `hermes-web` in `render.yaml` haelt den
Soll-Stand fest, stellt den bestehenden Dienst nach den Belegen aber nicht um:

- `docs/RUNBOOK-ANALYTICS-CONSENT.md` fuehrt die Static-Services als
  dashboard-managed.
- Am 2026-10-01 war Auto-Deploy bei Render an, obwohl `render.yaml` seit dem
  2026-06-24 `autoDeploy: false` nannte (Commits `85539dff` und `d0fb4aed`).
- Die Cache-Regel fuer das Hero-Video in `render.yaml` (seit 2026-07-02, Commit
  `cb3ad0c6`) liefert `sundartha.com` am 2026-11-30 nicht aus.

Render wendet eine Aenderung der Datei nur ueber einen verknuepften Blueprint an
(https://render.com/docs/infrastructure-as-code). Ob es einen gibt, ist im
Dashboard nicht nachgesehen; der Handgriff schadet in keinem Fall:

1. Render-Dashboard -> `hermes-web` -> "Settings" -> "Auto-Deploy" -> "Off" und
   speichern.
2. Nachsehen: nach dem naechsten Merge mit Aenderung unter `apps/web/`
   erscheint unter "Deploys" kein neuer Eintrag.

**Website live bringen:**

1. Im Labor pruefen. Ist der Stand dort noch nicht gebaut: GitHub -> Actions ->
   Workflow `staging` -> "Run workflow" auf `master`, ohne Lastlauf und ohne
   Alarmprobe.
2. Render-Dashboard -> `hermes-web` -> "Deploys" -> "Manual Deploy" -> "Deploy a
   specific commit" und den im Labor geprueften Commit waehlen.

**Ruecknahme:** Pull Request, der `autoDeploy` bei `hermes-web` in `render.yaml`
auf `true` setzt und den Test
`test/werkzeuge/website-live-nur-per-handstart.test.js` anpasst; dazu im
Render-Dashboard "Auto-Deploy" auf "On Commit".

### Staging (`hermes-staging`, `hermes-web-staging`)

Beide stehen nicht in `render.yaml`. Auto-Deploy schaltet ein Handbefehl mit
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

## Roter Staging-Nachtlauf im Slack-Kanal

Ist der Nachtlauf (`.github/workflows/staging.yml`) rot, schreibt der Schritt „Roten Nachtlauf melden“ zusätzlich zum Issue eine Nachricht an den Slack-Eingang aus dem Secret `SLACK_ALERT_URL` (Kanal #hermes-betrieb) und, freiwillig als zweiten Weg, einen Vorfall an den Better-Stack-Eingang aus `BETTER_STACK_ALERT_URL`. Den Slack-Webhook legen Antonio oder Jonas in den GitHub-Secrets an, nicht der Agent. Der Schritt „Roten Staging-Deploy melden“ und die Frühwarn-Probe (`scripts/anruf-probe/probe.mjs`, verlangt mindestens eines der beiden Secrets) melden auf denselben Wegen. Fehlt ein Secret, überspringt der Schritt diesen Weg und sagt das im Lauf. Wurde das Issue „Staging-Nachtlauf rot“ vor weniger als 60 Minuten zuletzt geändert, geht auf keinem Weg eine zweite Meldung raus (Quelle: `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`). Nimmt ein Weg nicht an, bleibt der Lauf wie er ist. Erster Schritt: den verlinkten Lauf öffnen.

Meldet eine Statusseite von Telnyx oder ElevenLabs gerade eine Störung, steht in der Meldung zusätzlich die Zeile „Anbieter meldet gerade Störung: <Anbieter>“. Das ist nur ein Hinweis für die Ursachensuche: Er löst keine Meldung aus, ändert weder Entprellung noch Issue, und eine nicht erreichbare Statusseite lässt die Zeile weg. Adressen und Stufen stehen in `tools/deploy-weg/einstellungen.mjs` (`anbieterStatusBauen`) und `tools/deploy-weg/netz.mjs` (`anbieterStoerungen`).

Ein roter Staging-Deploy-Lauf (Ereignis `push` nach master) meldet genauso über den Schritt „Roten Staging-Deploy melden“: Issue „Staging-Deploy rot“, Vorfall `deploy-staging`, entprellt je Stunde über `vorfallMelden` in `tools/deploy-weg/hoertest.mjs`. Das Issue bleibt offen, auch wenn der nächste Lauf grün wird; schließen tut es der Mensch nach der Ursache.

## Anrufprobe gegen Staging

Die Anrufprobe ruft in festem Takt die eigene Staging-Nummer an und prüft Annahme, Eröffnung, Dauer und Status; Kern, Grenzwerte und Wiederholregel stehen in `scripts/anruf-probe/` (Urteil in `urteil.mjs`, Abstand in `wiederholung.mjs`, Tagesgrenzen in `probe.mjs`). Sie läuft als Schritt „Anrufprobe“ im Job `staging` in `.github/workflows/staging.yml`: nach dem grünen Staging-Abwarten bei `push`, im Zeitplan (die Uhrzeit steht unter `schedule`) und per Handstart; der Schritt „Offene Probe-Anrufe beenden“ läuft immer und legt Probe-Anrufe auf, die nach einem Abbruch noch offen sind. Der erste rote Gesprächsversuch ist nur ein Hinweis im Lauf; erst die rote Wiederholung meldet (Ausnahme: die Vorab-Prüfung unten) über die Wege aus „Roter Staging-Nachtlauf im Slack-Kanal“. Jeder Lauf der Probe (Push, Handstart, Zeitplan) ohne eine der Variablen `STAGING_PROBE_ZIEL`, `STAGING_PROBE_AUFTRAGGEBER`, `STAGING_PROBE_VORNAME`, ohne das Secret `STAGING_PROBE_TOKEN` oder ohne Alarmweg endet rot mit `probe_uebersprungen_<name>_fehlt` und löst über die Schritte „Roten Staging-Deploy melden“ bzw. „Roten Nachtlauf melden“ den Alarm aus; nur der Aufräum-Schritt „Offene Probe-Anrufe beenden“ bleibt ohne Variable übersprungen. Antonio oder Jonas legen in GitHub die Variablen `STAGING_PROBE_ZIEL` (die Staging-Empfangsnummer), `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` (Auftraggeber und Vorname des Staging-Zugangs, sie bestimmen die erwartete Eröffnung) an; das Secret `STAGING_PROBE_TOKEN` trägt denselben Wert wie `HERMES_PROBE_TOKEN` auf der Staging-Instanz (Quelle: `config.auth.probeToken` in `src/konfiguration/rohwerte-auth.ts`); die Probe ruft damit nur `POST /intern/probe/mcp` (Route `src/routes/intern-probe-mcp.js`), nicht `/mcp`, und arbeitet immer als Bootstrap-Mandant `owner` der Staging-Instanz, dessen Profil zu `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` passen muss; `HERMES_PROBE_TOKEN` wird auf Live nie gesetzt. Lehnt die Staging-Instanz den Probe-Anruf ab, nennt die Zeile `Probe rot: messung grund=mcp_place_call_fehlgeschlagen:<Grund>` den Schlüssel des festen Ablehnungstexts (Quelle: `detailVon` in `scripts/anruf-probe/anrufer.mjs`, Texte in `src/i18n/mcp-denial-texts.ts` und `src/i18n/mcp-texts.ts`); `keine_identitaet` heißt, dass dem Mandanten `owner` der Auftraggeber-Name fehlt (Tor `owner_name` in `src/telephony/outbound-gates.ts`). Bei einem Fehler ohne festen Text hängt die Zeile den maskierten Auszug des Werkzeugtexts an (`... grund=mcp_place_call_fehlgeschlagen:<Klasse> text="<Auszug>"`; Länge, Ziffern-, Wort- und Token-Maske stehen in `auszugVon`, die Zuordnung zu Klasse und Auszug in `detailVon`, beides in `scripts/anruf-probe/anrufer.mjs`). Das Secret `STAGING_TEST_TOKEN` bleibt dem Lastlauf. Handstart mit `absichtlich_rot` macht auch die Probe rot und löst den Alarm aus. Auf Live läuft die Probe nie (Grenze: `docs/sicherheitsgrenzen.md`, SG-36). Weicht das Ziel ab, nennt die Zeile `probe_ziel_unerlaubt:` den Grund `adresse_nicht_staging`, `nummer_nicht_lesbar` oder `nummer_weicht_ab` (dann mit den letzten vier Ziffern beider Nummern; Leerzeichen, Bindestriche, Klammern und Punkte zählen nicht als Abweichung; Quelle: `zielGeprueft` in `scripts/anruf-probe/probe.mjs`). Nach einem grünen Zeitplan-Lauf meldet der Schritt „Lebenszeichen Anrufprobe“ der Better-Stack-Überwachung, dass die Probe lief; die Adresse steht im Secret `BETTER_STACK_HEARTBEAT_PROBE`, fehlt es, überspringt der Schritt (Quelle: `heartbeatMelden` in `tools/deploy-weg/hoertest.mjs`). Das Secret legen Antonio oder Jonas an.

Vorab-Prüfung: Nach Zielprüfung und Tagesgrenze und vor dem ersten Anruf stellt die Probe je Lauf eine Abfrage, die Methode `probe/voraussetzungen` auf `POST /intern/probe/mcp` mit den Sollwerten aus `STAGING_PROBE_AUFTRAGGEBER` und `STAGING_PROBE_VORNAME` (Probe-Seite `scripts/anruf-probe/vorab.mjs`, Prüfung `mandantMaengel` in `src/routes/intern-probe-mcp.js`). Bei einem Mangel ruft sie nicht an, schreibt alle Namen in eine Zeile `Probe rot: <Namen>` und meldet sofort, ohne Wiederholung, mit „Es fand kein Anruf statt“ über die Wege aus „Roter Staging-Nachtlauf im Slack-Kanal“. Die Namen stehen in `PROBE_MANGEL` (`src/begriffe/anrufe.ts`) und betreffen den Mandanten `owner` der Staging-Instanz: `mandant_nicht_aktiv`, `auftraggeber_fehlt`, `auftraggeber_weicht_ab`, `vorname_weicht_ab` (der in der Begrüßung wirksame Vorname, Quelle: `tenantContext` in `src/store/zustand/mandant.ts`); Leerraum am Rand zählt nicht. Auftraggeber und Vorname des Mandanten setzt ein Mensch. `vorab_nicht_lesbar` heißt, dass die Abfrage scheiterte (HTTP-Fehler, unbekannte Methode, Zeitüberschreitung oder unlesbare Antwort), zum Beispiel weil Staging einen Stand ohne die Methode fährt oder den Probe-Wert abweist. Der Aufruf `auflegen` fragt kein Vorab ab.

Agent-Einstellung im Vorab: Dieselbe Abfrage liest den Staging-Agenten mit dem Schlüssel des Dienstes (Agent: `ELEVENLABS_AGENT_ID` der Staging-Instanz) und vergleicht die Felder aus `PROBE_AGENT_FELDER` (`src/begriffe/anrufe.ts`) unter `conversation_config` mit der Vorlage `elevenlabs/agent_configs/outbound-agent.template.json` des laufenden Stands (Quelle: `probeAgentMaengel` in `src/elevenlabs/probe-agent-einstellung.ts`). Jedes abweichende oder fehlende Feld heißt `agent_weicht_ab:<Feld>`; weder Route noch Ausgabe nennen Werte. `agent_nicht_lesbar` heißt, dass auch der zweite Leseversuch scheiterte (HTTP-Fehler, Zeitüberschreitung nach `FRIST_JE_VERSUCH_MS` je Versuch oder Antwort ohne `conversation_config`). Beides macht wie jede rote Probe den Staging-Lauf rot; ein Produktions-Deploy wartet auf einen gruenen Lauf. Eine Abweichung behebt ein Mensch durch den Push der Vorlage auf den Staging-Agenten (`npm run elevenlabs:push`), nie durch Kürzen der Feldliste. Der Vergleich ersetzt den Drift-Abgleich aller besessenen Felder nicht (`npm run elevenlabs:drift`).

Prüfung der Prüfung: Im Zeitplan-Lauf des Jobs `staging` (`.github/workflows/staging.yml`, Schritt „Prüfung der Prüfung (monatlich)“, direkt vor „Heartbeat Nachtlauf“) läuft am Monatsersten (UTC) je Schicht eine absichtlich rote Bedingung und meldet eine als „Probe, kein echter Fehler“ gekennzeichnete Nachricht über `SLACK_ALERT_URL`; die Schichten stehen in `SCHICHTEN` in `tools/deploy-weg/hoertest.mjs` (`monatspruefung`), ein Anruf wird dabei nicht ausgelöst. Je Schicht steht die Zeile „Zeit bis Alarm Schicht <n>: <ms> ms“ im Log und in der Schritt-Zusammenfassung. Wird eine Schicht unter der roten Bedingung nicht rot, antwortet Slack nicht mit 2xx oder fehlt `SLACK_ALERT_URL`, endet der Schritt rot; dann läuft „Heartbeat Nachtlauf“ nicht, und die Better-Stack-Überwachung meldet den fehlenden Heartbeat. An allen anderen Tagen steht „übersprungen (nicht der Monatserste)“ im Log.

Die Probe führt das Gespräch mindestens `MINDESTDAUER_S` (`scripts/anruf-probe/urteil.mjs`) Sekunden und ist rot mit `zu_kurz`, wenn der Anruf früher endet. Als Begrüßung gilt die erste Zeile der Gegenseite mit Text, also mit mindestens einem Buchstaben oder einer Ziffer; ab ihr zählt auch der Stillstand. Die Probe ist rot mit `keine_antwort`, wenn nach der Begrüßung keine weitere Zeile der Gegenseite mit Text kommt (Quelle: `verlaufErgebnis` in `scripts/anruf-probe/anrufer.mjs`).

Drei weitere Gründe leitet `befundeVon` in `scripts/anruf-probe/anrufer.mjs` ab: `rauschzeile_beantwortet`, wenn vor der Begrüßung auf eine Zeile der Gegenseite ohne Text (zum Beispiel `...`) als Nächstes eine Agent-Zeile folgt; `vorspann_stumm`, wenn `get_call_status` den Fehlergrund `VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT` (`src/elevenlabs/vorspann-pruefung.ts`) meldet; `antwort_falsche_sprache`, wenn eine Zeile nach der Begrüßung (Agent oder Gegenseite) aus einer der Wortlisten in `FREMDSPRACHEN` (Englisch, Spanisch, Französisch) mindestens `MIN_FREMDWOERTER` Wörter enthält und keines aus `DEUTSCH`. Andere Sprachen erkennt die Probe nicht, eine unklare Zeile ist kein Befund. Gelesen werden die Zeilen, die `get_call_status` während des laufenden Anrufs liefert.

Die Probe misst außerdem die Zeit vom Start des Probe-Anrufs bis zum Klingeln am Ziel (Beginn des eingehenden Gegenanrufs in `list_calls`) und ist rot mit `klingeln_zu_spaet`, wenn sie über der Grenze liegt, bzw. mit `klingeln_fehlt`, wenn kein Wert lesbar ist (Grenze: `KLINGELN_GRENZE_S` in `scripts/anruf-probe/urteil.mjs`; Messung: `klingelnSekunden` in `scripts/anruf-probe/anrufer.mjs`). Die Teilzeiten dieser Strecke stehen im Server-Log unter `[el-vorspann] auftrag_bis_wahl` und `auftrag_bis_klingeln`.

Die Probe prüft zusätzlich, dass das Ergebnis vorgetragen wird: nach dem Anrufende muss `get_call_result` innerhalb der Frist ein nicht leeres `result_summary` liefern, das nicht der Platzhalter `mcp.awaitSummary` aus `src/i18n/locales.ts` ist, sonst ist die Probe rot mit `ergebnis_fehlt` (Quelle: `ergebnisAbwarten` in `scripts/anruf-probe/anrufer.mjs`, Urteil in `scripts/anruf-probe/urteil.mjs`; der Text der Zusammenfassung wird nie ausgegeben). Eine rote Anrufprobe lässt den Schritt „Heartbeat Nachtlauf“ nicht ausbleiben, er hängt nur an „Staging abwarten und prüfen“ und an der Prüfung der Prüfung; die Probe hat ihren eigenen Heartbeat. Die Probe ist ein Schritt im Staging-Lauf ohne `continue-on-error`; eine doppelt rote Probe beendet den Lauf mit `failure`, und ein Produktions-Deploy wartet auf einen grünen Push-Staging-Lauf für genau diesen Commit. So macht eine rote Probe den Staging-Lauf rot. Der Alarm kommt aus den Meldeschritten des roten Staging-Laufs.

Ist die Tagesgrenze der Probe erreicht (Quelle: `tagesStandOk` in `scripts/anruf-probe/probe.mjs`), wählt sie nicht und endet rot mit `probe_tageslimit_erreicht`. Der Staging-Lauf ist damit `failure` und macht den Staging-Lauf rot; ein Produktions-Deploy wartet auf einen gruenen Lauf; ein Commit, dessen Push-Lauf so endete, braucht erst einen grünen Wiederholungslauf. Eine eigene Alarmmeldung sendet die Probe in diesem Fall nicht; im Zeitplan-Lauf bleibt das Lebenszeichen der Anrufprobe aus.

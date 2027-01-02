# Runbook: Cookie-Einwilligung und Reichweitenmessung (Website)

Gilt fuer die Marketing-Site (`apps/web`, Static-Services `hermes-web` und
`hermes-web-staging`). Der eingeloggte Kundenbereich (`/app`, Gateway-Origin)
hat KEINE Reichweitenmessung und deshalb auch keinen Banner — dort gibt es nur
das notwendige Sitzungs-Cookie.

## Was heute laeuft

- `components/site/CookieConsent.astro` + `scripts/consent.js` (+ die reinen
  Entscheidungen in `scripts/consent-core.js`) + `styles/consent.css`: Banner auf allen
  Seiten mit `layouts/Rahmen.astro`, außer mit `schmal` (Bezahlen). Entscheidung in
  `localStorage["hermes.consent"]` = `{version, id, ts, necessary, statistics, marketing}`
  (`id` = Zufalls-UUID des Browsers, bleibt ueber Aenderung und Widerruf gleich).
- Der Banner erscheint **ungefragt, solange noch keine Entscheidung vorliegt** - beim
  ersten Besuch also immer, auch wenn heute nur Notwendiges laeuft (Owner-Entscheidung
  2026-09-27). Danach oeffnet ihn "Cookie-Einstellungen" (Fussband).
- **Er liegt nie ueber der Seite, sondern immer in ihr.** Die Frage steht am Platz
  `[data-consent-platz]`: auf der Startseite ist sie eine der Stimmen im Streifen unter
  Caesar (Sokrates fragt), sonst ein Streifen unter dem Kopf. "Einstellungen" tauscht dort
  die Frage gegen die Schalter. "Cookie-Einstellungen" im Fuss klappt dieselben Schalter im
  Fuss auf (`data-form="fuss"`), die Seite wird dafuer laenger. Wer ueber einen Link wie
  `/#preise` kommt, sieht die Frage erst oben auf der Seite; bis dahin laeuft nur Notwendiges.
- **Sie steht schon beim ersten Zeichnen da.** `scripts/gestaltung/cookie-frage.js` laeuft
  ungebuendelt im `<head>` und zeigt sie, sobald ihr Platz im HTML ankommt. Kaeme sie erst mit
  `consent.js`, spraenge die Seite auf langsamer Leitung (CLS 0,25 statt 0,006).
- "Nur notwendige" und "Alle akzeptieren" sehen gleich aus: Ablehnen ist so leicht wie Zustimmen.
- **Widerruf:** wird eine Kategorie abgewaehlt, deren Skript auf der Seite schon laeuft,
  laedt die Seite neu (ein geladenes Skript laesst sich nicht entladen). Pirsch laedt kein
  Skript, dort endet das Zaehlen sofort und ohne Neuladen.
- Notwendig (ohne Einwilligung, § 25 Abs. 2 Nr. 2 TDDDG): `hermes.lang.v2`
  (Sprachwahl), `hermes.consent` (die Entscheidung selbst), Sitzungs-Cookie im Kundenbereich.
- Statistik: Pirsch (Emvi Software GmbH, Deutschland), nur mit Einwilligung und nur, wenn beim
  Build `PUBLIC_PIRSCH_CODE` gesetzt ist. Marketing: kein Dienst.

## Einwilligungs-Protokoll (Nachweis, Art. 7 Abs. 1 DSGVO)

Jede Entscheidung (Zustimmung, Ablehnung, Aenderung, Widerruf) schickt `consent.js` per
`fetch` mit `keepalive` (Typ `text/plain`, kein CORS-Preflight) an
`POST <PUBLIC_GATEWAY_URL>/api/cookie-consent` (Ziel steht als `data-consent-log` an der
Karte, Quelle `lib/routes.js`). Der Gateway (`src/kundenkonto/cookie-consent-log.js`, gemountet im
pg-Block `src/wiring/web-login.js`) schreibt eine append-only Zeile in
`cookie_consent_log`: `at, consent_id, version, statistics, marketing, site`.
**Keine IP, kein User-Agent, kein Account/Tenant.** `site` = Host aus dem Origin-Header
(das Labor schreibt an den Staging-Gateway, nicht an die Produktion). Aufbewahrung
3 Jahre (§ 195 BGB), taeglicher Lauf `cookie-protokoll`, einmal fuer alle Server.

Antwortet der Gateway nicht oder mit einem Fehler, bleibt die Entscheidung in
`hermes.consent` unter `unlogged` stehen und geht beim naechsten Seitenaufruf erneut raus,
in der urspruenglichen Reihenfolge und hoechstens fuenfmal. `at` ist dann der Zeitpunkt
des Eintreffens. Verlaesst jemand die Seite, bevor die Antwort da ist, kann dieselbe
Entscheidung doppelt im Protokoll stehen; massgeblich bleibt die juengste Zeile.
Der Gateway muss die Antwort lesbar machen (`Access-Control-Allow-Origin: *`, sie ist leer):
**Gateway vor der Website ausrollen**, sonst steht jede Entscheidung bis zu fuenfmal da.

Voraussetzung: die CSP der Static Site muss den Gateway-Origin in `connect-src` fuehren,
sonst blockiert der Browser die Meldung still. Die Static-Services sind dashboard-managed:
den Header `Content-Security-Policy` im Render-Dashboard eintragen, bei **hermes-web**
aus `render.yaml`, bei **hermes-web-staging** aus `render-staging.yaml`
(`test/website-onboarding/cookie-consent-client.test.js` haelt render.yaml und PUBLIC_GATEWAY_URL gleich).

Nachweis im Streitfall (die Kennung steht im localStorage des Besuchers,
`hermesConsent.get().id` in der Browser-Konsole):

```sql
SELECT at, version, statistics, marketing, site
  FROM cookie_consent_log WHERE consent_id = '<id>' ORDER BY at;
```

## Wie ein Dienst mit eigenem Skript angebunden wird

Skripte, die Einwilligung brauchen, stehen als Platzhalter im HTML:

```html
<script type="text/plain" data-consent="statistics" data-src="https://host/script.js" data-domain="sundartha.com" defer></script>
```

`consent.js` verwandelt den Platzhalter genau einmal in ein echtes `<script>`,
sobald die Kategorie freigegeben ist (sofort, wenn eine gespeicherte
Entscheidung das erlaubt; sonst beim Klick). Alle weiteren Attribute wandern
mit. Inline-Code geht NICHT (CSP `script-src 'self'`) — nur `data-src`.
Zusaetzlich: `document`-Event `hermes:consent` (detail = Entscheidung) und
`window.hermesConsent.get()` / `.open()`.

## Besucherzaehlung mit Pirsch

`components/site/AnalyticsSlot.astro` und `scripts/statistik.js` (reine Entscheidungen in
`scripts/statistik-core.js`). Es laeuft kein fremdes Skript: Die Seite schickt selbst
`GET https://api.pirsch.io/hit` je Seitenaufruf und `POST https://api.pirsch.io/event` je
gezaehltem Klick, mit denselben Feldern wie das npm-Paket `pirsch-sdk` 2.10.1 (`web.js`).

- **Gezaehlt wird nur auf sundartha.com** (Host aus `site` in `astro.config.mjs`). Dasselbe
  Build unter app.sundartha.com und im Labor zaehlt nicht.
- **Adressen gehen gekuerzt raus:** nur `utm_*` bleibt, alles andere hinter `?` und alles hinter
  `#` faellt weg, auch bei der Herkunft. Bildschirmgroesse schicken wir nicht mit.
- **Klicks:** `data-statistik-ereignis="<Name>"` an einem Link oder Knopf zaehlt ihn, heute "Anmelden",
  "Tarif gewählt" (mit `data-statistik-tarif`), "KI verbinden" (mit `data-statistik-weg`) und
  "Kontakt per E-Mail".
- **Abschnitte:** `data-statistik-gesehen="<Name>"` zaehlt einmal je Seitenaufruf, wenn der Abschnitt
  eine Sekunde lang in der Bildschirmmitte steht, heute "Preise angesehen".
- **Aus Skripten:** `reportEvent("<Name>")` aus `scripts/statistik-melden.js`, heute "Beispielanruf
  angenommen" und "Wunsch abgeschickt" (ohne den Text des Wunsches).
- Auf jedes dieser Ereignisse zeigt in Pirsch ein Konversionsziel. Wer einen Namen aendert, aendert auch
  das Ziel, und wer etwas Neues zaehlt, nennt es in der Datenschutzerklaerung.
- Seiten mit `statistik={false}` (Widerruf rueckgaengig, Schluessel in der Adresse) und `schmal`
  (Bezahlen) zaehlen nicht.
- Wer erst auf einer spaeteren Seite zustimmt, wird ab dort gezaehlt, ohne die Kampagne des
  ersten Links.

Einschalten auf `hermes-web`. Beides wird im Render-Dashboard eingetragen, `render.yaml` allein
wirkt nicht:

1. `PUBLIC_PIRSCH_CODE` = "Identification Code" aus Pirsch (32 Zeichen, steht oeffentlich im HTML).
   In Pirsch muss die Domain sundartha.com eingetragen sein.
2. Header `Content-Security-Policy` aus `render.yaml` uebernehmen (`https://api.pirsch.io` in
   `connect-src`, `script-src` bleibt `'self'`).
3. Ausliefern nach `RUNBOOK-LAB-LIVE.md`, dann auf sundartha.com pruefen: "Nur notwendige" ->
   keine Anfrage an api.pirsch.io; "Alle akzeptieren" -> eine, und der Besuch steht in Pirsch.
   Die Antwort ist fuer die Seite nicht lesbar (`no-cors`), einen falschen Code sieht man nur
   daran, dass in Pirsch nichts ankommt.
4. Vertrag zur Auftragsverarbeitung mit Pirsch abschliessen (https://docs.pirsch.io/privacy).

Ausschalten: `PUBLIC_PIRSCH_CODE` loeschen und neu ausliefern.

Wechselt der Anbieter oder der Zweck: Datenschutzerklaerung (`src/data/legal/privacy.*.json`),
Banner-Texte (`lib/i18n.js`, Praefix `ck`) und `CONSENT_VERSION` in `scripts/consent-core.js`
gemeinsam aendern. Die hoehere Version fragt alle neu, denn eine alte Zustimmung galt nicht fuer
den neuen Dienst.

Soll ohne Frage gezaehlt werden (Entscheidung eines Menschen, siehe unten): nur `mayCount` in
`scripts/statistik-core.js` entscheidet das. Dazu die Schalter und Texte der Cookie-Frage und die
Rechtsgrundlage im Datenschutztext aendern.

## Hinweis zur Rechtslage (kein Rechtsrat)

Auch ohne Cookies ist offen, ob das Zaehlen eine Einwilligung braucht: Die Seite liest Adresse,
Titel und Herkunft im Browser aus und schickt sie an einen Dienstleister (§ 25 Abs. 1 TDDDG).
Ohne Einwilligung ist es vertretbar, aber nicht sicher. Deshalb laeuft es hier hinter der
Kategorie "Statistik". Die Einwilligung muss vor dem ersten Laden vorliegen,
Ablehnen muss so leicht sein wie Zustimmen (beides ist im Banner so gebaut).

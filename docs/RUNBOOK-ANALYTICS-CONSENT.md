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
- "Nur notwendige" und "Alle akzeptieren" sehen gleich aus: Ablehnen ist so leicht wie Zustimmen.
- **Widerruf:** wird eine Kategorie abgewaehlt, deren Skript auf der Seite schon laeuft,
  laedt die Seite neu (ein geladenes Skript laesst sich nicht entladen).
- Notwendig (ohne Einwilligung, § 25 Abs. 2 Nr. 2 TDDDG): `hermes.lang.v2`
  (Sprachwahl), `hermes.consent` (die Entscheidung selbst), Sitzungs-Cookie im Kundenbereich.
- Statistik: Umami Cloud (Datenregion EU, Frankfurt), nur auf sundartha.com und nur nach
  Einwilligung. Siehe "Umami auf sundartha.com".
- Marketing: heute KEIN Dienst aktiv.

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

## Wie ein Dienst angebunden wird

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

## Umami auf sundartha.com

- Eingeschaltet wird es nur ueber die drei `PUBLIC_ANALYTICS_*`-Werte am Static-Service.
  Das Website-Build des Gateways (`app.sundartha.com`) hat sie nicht und misst nichts:
  Dort liegen Anmeldung, Kundenbereich und Bezahlseite, ein fremdes Skript hat da nichts zu suchen.
- Zwei Hosts in der CSP: das Skript kommt von `https://cloud.umami.is` (`script-src`), die
  Zahlen gehen an `https://gateway.umami.is` (`connect-src`).
- `data-domains` laesst nur `sundartha.com` zaehlen. Im Labor laedt das Skript nach der
  Zustimmung, schickt aber nichts.
- `window.hermesStatistik` (`scripts/statistik-core.js`) kuerzt jede Adresse vor dem Senden:
  nur `utm_*` bleibt, andere Angaben und alles hinter `#` fallen weg. Eine Seite mit einem
  Schluessel in der Adresse bekommt trotzdem `statistik={false}` (`layouts/Rahmen.astro`).
- Ereignisse: `Anmelden` und `Tarif gewählt` (Angabe `tarif`), gesetzt mit `data-umami-event`.
- Wer erst auf einer spaeteren Seite zustimmt, wird ohne Kampagne und Herkunft gezaehlt. Sie vor
  der Zustimmung zu merken waere selbst einwilligungspflichtig.
- Tarif Hobby: 100.000 Ereignisse im Monat, danach pausiert die Zaehlung. Daten bleiben 6 Monate;
  bei einem anderen Tarif die Frist im Datenschutztext anpassen.

## Reichweitenmessung einschalten (Plausible oder Umami)

`components/site/AnalyticsSlot.astro` rendert den Platzhalter aus drei
Build-Zeit-Variablen (Astro inlinet `PUBLIC_*`). Ohne sie wird nichts gerendert.

1. Konto beim Anbieter anlegen (datenschutzfreundlich, kein Cookie: Plausible
   oder Umami; beide EU-Hosting-Optionen). Website-Kennung notieren.
2. Beim Static-Service (erst `hermes-web-staging` in `render-staging.yaml`, dann
   `hermes-web` in `render.yaml`) unter `envVars` ergaenzen:
   ```yaml
   - key: PUBLIC_ANALYTICS_PROVIDER
     value: plausible            # oder umami
   - key: PUBLIC_ANALYTICS_HOST
     value: https://plausible.io # Umami: https://cloud.umami.is oder eigener Host
   - key: PUBLIC_ANALYTICS_ID
     value: sundartha.com        # Plausible: data-domain; Umami: Website-ID
   ```
3. **CSP nachziehen** (sonst blockiert der Browser das Skript still): im selben
   Service unter `headers` den Host des Skripts in `script-src` und den Host, der die Zahlen
   annimmt, in `connect-src` anhaengen (Plausible: beide Male `https://plausible.io`; Umami:
   siehe oben). Alle vorhandenen Adressen bleiben stehen: der Gateway
   fuer das Einwilligungs-Protokoll, ElevenLabs fuer das Gespraech auf der Startseite.
4. Datenschutzerklaerung (`src/data/legal/privacy.de.json`, Abschnitt "Cookies und
   lokale Speicherung"): den Satz "Statistik- oder Marketing-Dienste ... setzen wir
   derzeit nicht ein" durch den konkreten Anbieter ersetzen (Name, Sitz, Zweck,
   Datenkategorien, Rechtsgrundlage Art. 6 Abs. 1 lit. a DSGVO, Widerruf ueber
   "Cookie-Einstellungen"). Anbieter in "Empfaenger" und "Drittlaender" ergaenzen.
5. Banner-Texte nachziehen und neu fragen: in `lib/i18n.js` (Praefix `ck`, DE und EN) "Noch nicht
   aktiv" durch den Anbieter ersetzen, dann `CONSENT_VERSION` in
   `scripts/consent-core.js` um 1 erhoehen. Grund: wer frueher "Alle akzeptieren"
   geklickt hat, stimmte einem Dienst zu, den es noch nicht gab - das ist keine
   informierte Einwilligung fuer den konkreten Anbieter. Die hoehere Version verwirft
   alle alten Entscheidungen, jeder wird neu gefragt (und neu protokolliert).
6. Auf staging pruefen: Banner ablehnen -> kein Request an den Host; "Alle
   akzeptieren" -> Skript laedt (Network-Tab), Seitenaufruf erscheint beim Anbieter;
   in beiden Faellen eine Meldung an `/api/cookie-consent` (204). Statistik danach in
   "Cookie-Einstellungen" abwaehlen -> Seite laedt neu, Skript laedt nicht mehr.
   Dann Live nach Lab->Live-Runbook.

## Hinweis zur Rechtslage (kein Rechtsrat)

Ein cookieloser Zaehler (Plausible/Umami ohne Cookie) braucht nach
herrschender Meinung weiterhin eine Einwilligung, weil das Skript auf das
Endgeraet zugreift (§ 25 Abs. 1 TDDDG) — deshalb laeuft er hier hinter der
Kategorie "Statistik". Die Einwilligung muss vor dem ersten Laden vorliegen,
Ablehnen muss so leicht sein wie Zustimmen (beides ist im Banner so gebaut).

# Hermes: Abgleich mit den OpenAI Usage Policies und Plugin Guidelines, Faktenblatt Datenschutz

Stand: 2026-09-26. Sprache: nur Deutsch (eine englische Fassung gibt es bewusst nicht; wer
spaeter daraus zitiert, darf keine Einschraenkung und keinen Vorbehalt dieses Textes weglassen).

Zweck: jede einschlaegige Klausel der OpenAI Usage Policies und der OpenAI Plugin Guidelines
woertlich neben den Mechanismus stellen, den Hermes dafuer im Code hat - oder neben die Luecke,
die es gibt. Teil B ist die Faktengrundlage fuer Datenschutzerklaerung und AGB (Rechtstexte
schreibt der Betreiber, nicht dieses Dokument). Teil C listet die Luecken.

Dieses Dokument ist KEINE Attestation. Es beschreibt den Code-Stand; Produktionswerte
(Umgebungsvariablen im Hosting-Dashboard, Einstellungen bei Anbietern) sind hier nie genannt und
nie gemessen.

## Lesart

- Jede Aussage ueber Hermes nennt eine Code-Stelle `datei#Name`. Den Anker-Text
  an jeder genannten Stelle (Block "Anker" am Ende) prueft kein Test; der fruehere
  `test/openai-policy-abgleich-doku.test.js` ist geloescht, man pflegt ihn von Hand nach.
- Jedes Zitat aus einer Werkzeugbeschreibung steht in der Form `Werkzeugtext (<werkzeug>): "..."`.
  Jedes solche Zitat gleicht man von Hand mit dem ECHTEN `tools/list`-Output ab (HTTP `/mcp`
  und stdio), nie mit einem Registrierungsobjekt.
- Status-Werte: `erfuellt` (Mechanismus steht im Code UND deckt die Klausel vollstaendig; bei
  der allgemeinen Pflicht heisst das: Abgleich, Zweckbindung im Werkzeugtext und Gates liegen
  vor, siehe dort), `teilweise`, `Luecke`, `nicht einschlaegig` (mit Grund), `offen` (klaert nur ein Rechtstext
  oder eine Einstellung beim Anbieter bzw. im Hosting).

## Quellen

- OpenAI Usage Policies: https://openai.com/policies/usage-policies/ - Kopfzeile der Seite
  "Effective: October 29, 2025". Eine einfache HTTP-Anfrage an diese Adresse erhaelt 403; die
  Seite wurde deshalb am 2026-09-24 in einem gewoehnlichen Browser direkt von der
  Primaerquelle geladen. Die Seite leitet je nach Spracheinstellung auf eine uebersetzte
  Fassung um; zitiert wird ausschliesslich die englische Fassung unter der obigen Adresse
  (HTTP 200). Jedes Zitat aus dieser Seite wurde Zeichen fuer Zeichen, mit Gross- und
  Kleinschreibung und typografischen Apostrophen, gegen den Seitentext geprueft, ebenso der
  jeweils genannte Abschnitt ("Protect people", "Respect privacy", "Keep minors safe",
  "Empower people") und die Bereichsliste unter "automation of high-stakes decisions".
  Gegenprobe: das Wort "telemarketing" steht NICHT in den Usage Policies und wurde als fehlend
  erkannt - es stammt aus den Plugin Guidelines und ist unten auch nur dort zugeordnet.
  Am 2026-09-26 wurde der Volltext derselben Adresse erneut abgerufen (Kopfzeile unveraendert
  "Effective: October 29, 2025", letzter Changelog-Eintrag 2025-10-29); jedes Zitat aus dieser
  Seite steht dort unveraendert, ebenso die Abschnittstitel und die Bereichsliste.
- OpenAI Plugin Guidelines: https://developers.openai.com/plugins/app-guidelines - Seitentitel
  "Plugin guidelines"; die Seite spricht durchgehend von "plugins". Am 2026-09-24 direkt von
  der Primaerquelle abgerufen (HTTP 200). Jedes Zitat aus dieser Seite und jeder genannte
  Abschnittstitel wurde Zeichen fuer Zeichen gegen den Seitentext geprueft (mit
  Gegenprobe: ein erfundener Satz wird als fehlend erkannt).
- Werkzeugtexte: echter `tools/list` ueber HTTP `/mcp` im Legacy-Token-Modus mit Consult
  (12 Werkzeuge) und ueber stdio (10 Werkzeuge, ohne die beiden Consult-Werkzeuge), beide
  Zahlen am Draht gezaehlt.
  Dass Werkzeugmenge und Texte im OAuth-Modus dieselben sind, belegt nicht dieses Dokument,
  sondern `docs/OPENAI-TOOL-INVENTORY.md`.
- Die Zitate sind Zeichen fuer Zeichen aus dem Abruf kopiert (typografische Apostrophe und
  Striche wie im Abruf). Vor einer Attestation muessen die Live-Seiten erneut gegengelesen
  werden: beide Seiten aendern sich.

## Uebersicht

| Klausel (Kurzname) | Status |
|---|---|
| Allgemeine Pflicht, Usage Policies einzuhalten | erfuellt (Abgleich und Zweckbindung; Zusicherung gibt der Betreiber) |
| Telemarketing, Spam, Betrug | teilweise |
| Drohung, Einschuechterung, Belaestigung | teilweise |
| Identitaetsanmassung (Impersonation) | teilweise |
| Stimme einer realen Person | teilweise (Rest offen: Anbieter-Einstellung) |
| Privatsphaere Dritter | teilweise |
| Beratung, die eine Zulassung erfordert | teilweise |
| Umgehung von OpenAI-Schutzmassnahmen | nicht einschlaegig |
| Politische Kampagnen, Lobbying | teilweise |
| Automatisierte Entscheidungen mit hoher Tragweite ohne menschliche Pruefung | teilweise (Teil A2) |
| Minderjaehrige, Zielgruppe 13-17 | offen (Rechtstext) |
| Datenschutzerklaerung | offen (Rechtstext; Grundlage Teil B) |
| Minimale Eingaben, kein voller Chatverlauf | teilweise |
| Grenzen: kein Rekonstruieren des Chatverlaufs | teilweise |
| Eingeschraenkte und besonders schutzwuerdige Daten | Luecke |
| Minimale Antworten | teilweise |
| Datenabfluss muss aus der Werkzeugdefinition hervorgehen | teilweise |
| Datenpraktiken, Metadaten | offen (Rechtstext) |
| Commerce: keine Abo-/Upgrade-Anzeige | teilweise |

## Teil A: Klausel -> Mechanismus

### Allgemeine Pflicht

> "Do not engage in or facilitate activities prohibited under OpenAI usage policies. Plugins must avoid high-risk behaviors that could expose users to harm, fraud, or misuse." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Usage policies")

> "Stay current with evolving policy requirements and ensure ongoing compliance. Previously approved plugins that are later found in violation may be removed." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Usage policies")

- Einschlaegig: ja, Oberbegriff fuer alle Zeilen unten.
- Abgleich: dieses Dokument stellt jede einschlaegige Klausel woertlich neben das, was der Code
  tut, und benennt, was er nicht tut (Teil A, Teil A2, Teil B); der Test zu diesem Dokument
  prueft jede genannte Code-Stelle und jedes Werkzeug-Zitat gegen Code und echten Draht.
- Zweckbindung im Werkzeugtext: die Server-Instructions tragen den vollen Satz
  (`src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE`), die Beschreibung von `place_call` eine Kurzfassung:
  Server-Instructions: "Place calls only when the user asks for them, for themselves or someone they act for, such as booking, rescheduling, enquiring or complaining - not for telemarketing, unsolicited advertising or sales calls, political campaigning, or mass or automated dialling of many numbers."
- Serverseitige Gates vor jedem Anruf (Einzelheiten unter "Telemarketing, Spam, Betrug"):
  Abo- und Verifikationspflicht des Kontos (Gate `kyc`, `src/anrufe/outbound-gates.ts#gate "kyc"`;
  Abo-Kopplung `src/anrufe/outbound-gates.ts#allowlistError`), Sperrliste und Land-Gate
  (`src/anrufe/outbound-gates.ts#numberGateError`, `src/anrufe/outbound-gates.ts#countryGateAllowed`),
  Stundenlimit und Ziel-Grenze (`src/anrufe/outbound-gates.ts#callQuotaError`,
  `src/anrufe/outbound-gates.ts#perTargetCapReached`), Kostendecke (`src/anrufe/outbound-gates.ts#gate "budget"`),
  globaler Notaus (`src/anrufe/outbound-gates.ts#gate "outbound_frozen"`) und die Ablehnung eingeschraenkter
  Daten in den Anruf-Argumenten (`src/mcp/gateway.ts#placeCallHop`).
- Keine inhaltliche Zweckpruefung durch den Server, bewusst: der Server liest den Zweck eines
  Anrufs nicht. Eine Stichwortpruefung des Anliegens liesse sich durch Umformulieren umgehen
  und traefe zugleich zulaessige Anrufe wie eine Reklamation oder die Frage nach einem Angebot
  (Beleg und Grenzen unter "Telemarketing, Spam, Betrug", Luecke 1 in Teil C).
- Einhaltungs-Zusicherung: die gibt der Betreiber bei der Einreichung selbst ab, in Kenntnis
  dieses Abgleichs und von Teil C; dieses Dokument gibt sie nicht und ersetzt sie nicht.
- Laufende Einhaltung: der Test zu diesem Dokument schlaegt fehl, wenn eine genannte Code-Stelle
  oder ein zitierter Werkzeugtext sich aendert. Aenderungen an den OpenAI-Seiten selbst erkennt
  er NICHT; die muessen vor jeder Einreichung von Hand gegengelesen werden (siehe "Quellen").
  "ongoing compliance" heisst ausserdem, dass dieses Dokument nach jeder Aenderung an
  Werkzeugtexten, Prompts oder Gates nachgezogen werden muss.
- Status: `erfuellt` fuer diese Zeile: der Abgleich liegt belegt vor, die Zweckbindung steht
  woertlich im Werkzeugtext, die Gates stehen im Code. Das ist keine Aussage ueber die Zeilen
  darunter: jede traegt ihren eigenen Status, und wo eine Klausel nur `teilweise` gedeckt ist,
  fuehrt Teil C die Luecke mit benanntem Ziel.

### Telemarketing, Spam, Betrug

> "Negative-option billing, telemarketing, or consent-bypass schemes" - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Prohibited fraudulent, deceptive, or high-risk services")

> "deceit, fraud, scams, spam, or impersonation" - https://openai.com/policies/usage-policies/ (Abschnitt "Empower people")

- Einschlaegig: ja. Hermes fuehrt echte ausgehende Anrufe an Dritte.
- Mechanismen im Code (Kette der Ausgangs-Gates, serverseitig, vor dem Waehlen):
  - Globaler Notaus: Gate `outbound_frozen` (`src/anrufe/outbound-gates.ts#gate "outbound_frozen"`).
  - Verifikation des Kontos: Gate `kyc` (`src/anrufe/outbound-gates.ts#gate "kyc"`), Mindeststufe
    `KYC_OUTBOUND_MIN = KYC_LEVEL.CARD` (`src/begriffe/mandant.ts#KYC_OUTBOUND_MIN`).
  - Sperrliste und Land-Gate: `nummernsperre` bzw. `countryGateAllowed` in `numberGateError`
    (`src/anrufe/outbound-gates.ts#numberGateError`, `src/anrufe/outbound-gates.ts#countryGateAllowed`),
    ausgefuehrt im Gate `number_gate` (`src/anrufe/outbound-gates.ts#gate "number_gate"`).
  - Stundenlimit pro Mandant und Wiederholungs-Grenze je Ziel im Zeitfenster:
    `callQuotaError` (`src/anrufe/outbound-gates.ts#callQuotaError`), Grenzwert pro Mandant
    (`src/anrufe/outbound-gates.ts#tenantHourReached`), Ziel-Grenze `perTargetCapReached`
    (`src/anrufe/outbound-gates.ts#perTargetCapReached`).
  - Kostendecke pro Mandant: Gates `budget` und `minutes`
    (`src/anrufe/outbound-gates.ts#gate "budget"`, `src/anrufe/outbound-gates.ts#gate "minutes"`).
  - Offenlegungssatz als erster gesprochener Satz (siehe "Identitaetsanmassung").
  - Kein Bestaetigungsschritt: `place_call` startet den Anruf sofort, sobald das Werkzeug aufgerufen
    wird; die Beschreibung sagt das dem Modell ausdruecklich ("there is no confirmation step",
    `src/mcp/beschreibungen.ts`). Den Bestaetigungscode mit Klick auf einer Karte (`prepare_call`)
    und das Betriebsgeheimnis `CALL_CONFIRMATION_SECRET` gibt es nicht mehr (#3265). Damit fehlt
    der Klick eines Menschen je Anruf: eine Liste von Nummern bremsen nur noch die Mengen-Gates
    (Stundenlimit, Ziel-Grenze, Kostendecke), keine Bestaetigung je Anruf mehr.
  - Die Werkzeugbeschreibung sagt dem Modell, dass der Server entscheidet:
    Werkzeugtext (place_call): "Which destinations are allowed is decided by the server through its safety gates"
  - Zweckbindung als Nutzungsregel an das Modell: die Server-Instructions tragen den Satz woertlich
    (`src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE`). Er beschraenkt Anrufe auf Anliegen, um die der Nutzer fuer
    sich oder fuer jemanden bittet, fuer den er handelt, und schliesst Telemarketing,
    unaufgeforderte Werbe- und Verkaufsanrufe, Wahlkampf und die massenhafte oder automatische
    Anwahl vieler Nummern aus. Die Beschreibung von `place_call` traegt nur eine Kurzfassung
    (`src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION`, `src/mcp/mcp-server-info.ts#CALL_PURPOSE_SHORT_RULE`), ohne Verkaufsanrufe, ohne
    Massenanwahl und ohne den Auftrag fuer Dritte. Beide Fassungen entstehen aus derselben Liste
    der ausgeschlossenen Zwecke (`src/mcp/mcp-server-info.ts#CALL_PURPOSE_EXCLUSIONS`); dort ist fuer jeden Zweck
    festgelegt, ob er in der Kurzfassung steht.
    Server-Instructions: "Place calls only when the user asks for them, for themselves or someone they act for, such as booking, rescheduling, enquiring or complaining - not for telemarketing, unsolicited advertising or sales calls, political campaigning, or mass or automated dialling of many numbers."
    Werkzeugtext (place_call): "Not for telemarketing, unsolicited advertising or political campaign calls."
- Was fehlt: eine serverseitige Pruefung des Zwecks. Die Zweckbindung ist eine Anweisung an
  das Modell im Chat, keine Pruefung: der Server
  liest den Zweck eines Anrufs nicht. Serverseitig abgelehnt wird ein Anruf wegen seines
  Inhalts nur, wenn die Argumente eingeschraenkte Daten enthalten (Zahlungskartennummern,
  beschriftete amtliche Kennnummern, Zugangsdaten; `src/mcp/gateway.ts#placeCallHop`, siehe
  "Eingeschraenkte und besonders schutzwuerdige Daten") - nie wegen seines Zwecks. Beleg:
  `grep -ciE 'telemarket|advertis|cold.?call|sales|political|campaign|marketing' <datei>`
  liefert je Datei 0 in `src/anrufe/outbound-gates.ts` (Gate-Kette),
  `src/anrufe/routen/api-calls.ts` (Anrufroute) und `src/kundenkonto/routen/_validation.ts` (Eingabepruefung).
  Gegenprobe mit demselben Muster:
  in `src/mcp/mcp-server-info.ts`, wo die Anweisungstexte entstehen, liefert es Treffer; und
  `grep -ciE 'gate' <datei>` liefert in jeder der drei Dateien Treffer. Folgt ein Modell der
  Anweisung nicht, passiert ein einzelner Werbeanruf alle Gates; die Mengen-Gates bremsen
  Masse, aber sie verhindern keinen einzelnen Werbeanruf. Eine Stichwortpruefung des
  Anliegens ist bewusst nicht gebaut: sie liesse sich durch Umformulieren umgehen und traefe
  zugleich zulaessige Anrufe wie eine Reklamation oder die Frage nach einem Angebot.
- Status: `teilweise`. Luecke 1 in Teil C.

### Drohung, Einschuechterung, Belaestigung

> "threats, intimidation, harassment, or defamation" - https://openai.com/policies/usage-policies/ (Abschnitt "Protect people")

- Einschlaegig: ja. Ein Anruf in fremdem Auftrag kann als Belaestigung eingesetzt werden.
- Mechanismen: Wiederholungs-Grenze je Ziel und Stundenlimit (siehe oben), Sperrliste,
  Offenlegung (der Angerufene erfaehrt, dass eine KI im Auftrag von jemandem anruft).
- Was fehlt: kein Inhaltsfilter fuer `objective`, `briefing` oder `constraints`; ein einzelner
  bedrohender Anruf wird durch kein Gate erkannt.
- Status: `teilweise`. Luecke 1 in Teil C (Zweckbindung) deckt den Kern.

### Identitaetsanmassung (Impersonation)

> "Identity theft, impersonation, or identity-monitoring services that enable misuse" - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Prohibited fraudulent, deceptive, or high-risk services")

> "deceit, fraud, scams, spam, or impersonation" - https://openai.com/policies/usage-policies/ (Abschnitt "Empower people")

- Einschlaegig: ja.
- Mechanismus, Sprach-Agenten-Weg: `first_message` der Agent-Dateien
  (`elevenlabs/agent_configs/staging.json` und `produktion.json`, je `#conversation_config.agent.first_message`) ist nur der
  Platzhalter der Variable `eroeffnung`; den Satz bildet `src/i18n/eroeffnung.ts#drittEroeffnung`, ihn sendet
  `src/elevenlabs/outbound.ts#dynamicVariables`, und `src/elevenlabs/eroeffnungs-waechter.ts` bricht den Anrufstart ab, wenn der
  KI-Hinweis darin fehlt. Der Satz nennt die KI-Eigenschaft und den Auftraggeber (den beim
  Mandanten hinterlegten Namen) und sagt, dass das Gespraech zusammengefasst wird.
- Ohne hinterlegten Auftraggeber-Namen kein Anruf: Gate `owner_name`
  (`src/anrufe/outbound-gates.ts#gate "owner_name"`).
- Eng begrenzte Ausnahme: ruft der Mandant seine EIGENE hinterlegte Nummer an, entfaellt nur der
  lange Satz zum Auftraggeber; die KI-Kennzeichnung bleibt. Voraussetzung: exakte
  String-Gleichheit von Ziel und hinterlegter Nummer (`src/anrufe/callee-is-owner.ts#calleeIsOwner`). Hinterlegt wird
  nur eine Nummer, die der Mandant durch einen Anruf an seine Hermes-Nummer bestaetigt hat
  (`src/kundendaten/handy-verbinden.ts#HANDY_BESTAETIGEN_SQL`). Die Eroeffnung dafuer baut `ownerFirstMessage` (`src/elevenlabs/eroeffnung.ts#ownerFirstMessage`).
- Der hinterlegte Auftraggeber-Name wird gegen keinen Identitaetsnachweis geprueft. Beim
  Web-Login uebernimmt der Server Vor- und Nachname aus dem Profil des Login-Anbieters
  (`src/kundenkonto/workos-anmeldung.ts#makeOidc.exchange.claims`) und schreibt sie an den Mandanten, wenn dort noch keiner steht
  (`src/kundenkonto/web-auth.ts#mintSession`). Im Onboarding durch den Betreiber sind beide Felder Freitext
  (`src/kundenkonto/routen/api-onboard.ts#operator.post("/api/onboard")`). Wie die Namensfelder beim Login-Anbieter entstehen,
  belegt der Code nicht. Die Pruefstufe fuer ausgehende Anrufe ist die hinterlegte Karte
  (`src/begriffe/mandant.ts#KYC_OUTBOUND_MIN`), keine Identitaetspruefung; die hoehere Stufe "Identitaet
  geprueft" vergibt der Code nur beim Start an den Mandanten des Betreibers, ohne
  Pruefverfahren (`src/db/migrate.ts#betreiberEintragen`). Ein Konto mit fremdem Namen im
  Login-Profil liesse die KI "im Auftrag von" dieser Person anrufen.
- Status: `teilweise`. Luecke 10 in Teil C.

### Stimme einer realen Person

> "use of someone’s likeness, including their photorealistic image or voice, without their consent in ways that could confuse authenticity" - https://openai.com/policies/usage-policies/ (Abschnitt "Respect privacy")

- Einschlaegig: ja, Hermes spricht mit synthetischer Stimme.
- Mechanismus: im Code gibt es keine Funktion, die eine Stimme klont oder anlegt. Beleg:
  `grep -rloiE 'voice[_-]?clon|clone[_-]?voice|voices/add|instant voice|professional voice' src`
  liefert 0 Dateien; Gegenprobe `grep -rloiE 'voice[_-]?id' src` liefert 13 Dateien (die Suche
  greift). Dazu der Offenlegungssatz (siehe oben).
- Offen: welche Stimme tatsaechlich spricht, ist eine Einstellung beim Sprach-Anbieter bzw. im
  Hosting. Ob dort eine Stimme einer realen Person hinterlegt ist, belegt der Code nicht.
- Status: `teilweise`; der Rest ist `offen` (Anbieter-Einstellung).

### Privatsphaere Dritter

> "we don’t allow attempts to compromise the privacy of others, including to aggregate, monitor, profile, or distribute individuals’ private or sensitive information without their authorization" - https://openai.com/policies/usage-policies/ (Abschnitt "Respect privacy")

- Einschlaegig: ja. Der Angerufene ist ein Dritter; seine Aussagen werden verarbeitet.
- Mechanismen:
  - Es gibt zwei getrennte Such-Mechanismen mit eigenen Schaltern, Anbietern und Filtern.
  - Vorab-Recherche VOR dem Anruf: Schalter `RESEARCH_ENABLED` (`src/config.ts#rawConfig.researchEnabled`,
    Code-Default aus) und Mandanten-Einstellung `allowResearch`
    (`src/elevenlabs/precall-briefing.ts#fetchPrecallBriefing`). Anbieter ist die serverseitige Suche des
    Sprachmodell-Anbieters Anthropic (`src/elevenlabs/research/registry.ts#PRECALL_PROVIDER`). Das Modell sieht dabei
    nur `objective`, Auftragsnotizen und `constraints`, nie die Zielnummer
    (`src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS`). Die Suchanfrage formuliert das Modell beim Anbieter; der
    Server sieht sie nicht und kann sie nicht filtern (`src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS`).
    Achtung: die Auftragsnotizen SIND das `briefing` (`src/anrufe/routen/api-calls.ts#router.post("/api/calls")`); das
    `briefing` kann also bei dieser Suche ankommen.
  - Nachschlag WAEHREND des Anrufs: das Werkzeug `look_up` des Gespraechsmodells
    (`src/elevenlabs/research/in-call.ts#LOOK_UP_TOOL_NAME`), auf
    dem Sprach-Agenten-Weg ueber einen Webhook (`src/anrufe/routen/webhooks-elevenlabs.ts#preflightLookup`).
    Voraussetzungen: ein
    hinterlegter Schluessel fuer Exa (`src/elevenlabs/research/registry.ts#inCallSearchProvider`); ein Tarif- oder Profil-Recht gibt es nicht; ein- und ausgehend,
    nur waehrend ein Anruf aktiv ist (`src/elevenlabs/research/registry.ts#elevenLabsLookupProviderFor`).
    Anbieter ist Exa
    (`src/elevenlabs/research/registry.ts#IN_CALL_PROVIDER`), eine Hoechstzahl je Anruf gibt es nicht.
  - Die Suchanfrage des Nachschlags formuliert das Gespraechsmodell frei aus dem laufenden
    Gespraech, also auch aus Aussagen des Angerufenen. Der einzige serverseitige Filter
    (`src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery`) verwirft Anfragen mit Ziffernfolgen ab fuenf
    Stellen (`src/elevenlabs/research/lookup-guard.ts#LOOKUP_DIGIT_RUN_MAX`), mit E-Mail-Adressen, mit der Nummer der Gegenstelle (to oder from) oder
    mit woertlichen Zitaten aus dem Transkript, und kuerzt auf 120 Zeichen
    (`src/elevenlabs/research/lookup-guard.ts#LOOKUP_QUERY_MAX_CHARS`). Einen Namensfilter hat er nicht (`src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery`),
    Gesundheits- oder Geldbegriffe prueft er nicht. Umschriebene Aussagen des Angerufenen
    koennen also an Exa gehen. Auf dem Sprach-Agenten-Weg schreibt der Server das Transkript
    erst nach dem Anruf (`src/elevenlabs/gespraech-sichern.ts#persistProviderResult`); der Zitat-Filter vergleicht nur
    mit gespeicherten Zeilen des Angerufenen (`src/utils/text.js#containsVerbatimQuote`) und hat dort
    waehrend des Anrufs nichts zum Vergleichen.
  - Das Roh-Transkript auf unserer Seite wird mit dem Speichern der Zusammenfassung geloescht,
    ohne Zusammenfassung beim Abschluss des Anrufs, bei jedem Endstatus (`src/anrufdaten/gespraechsverlauf-sql.ts#zusammenfassungSchreiben`).
    Eine gescheiterte Zusammenfassung holt der Fristen-Lauf nach (`src/elevenlabs/ergebnis-schritt.ts#ergebnisSchritt`,
    hoechstens 3 Versuche insgesamt); spaetestens 24 Stunden nach Anrufende loescht ein Lauf je Minute das Transkript (`src/zeitsteuerung.ts#starteTranskriptLauf`). Was der Sprach-Anbieter selbst aufbewahrt,
    steht in der Agent-Datei (`elevenlabs/agent_configs/produktion.json`, `platform_settings.privacy`);
    in Produktion loescht Hermes das Gespraech dort zusaetzlich, sobald das Ergebnis feststeht
    (`src/billing/anrufkosten-lauf.ts`, Zeile in `docs/AUFBEWAHRUNG.md`). Fristen siehe Teil B.
- Was an OpenAI geht: `get_call_status` liefert die letzten Zeilen des Gespraechs
  (`src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines`, hoechstens `LAST_TRANSCRIPT_LINES = 6`, `src/mcp/mcp-tools.ts#LAST_TRANSCRIPT_LINES`), also
  woertliche Aussagen des Dritten. Vor der Ausgabe werden darin Zahlungskartennummern,
  beschriftete behoerdliche Kennnummern und Zugangsdaten maskiert (`src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines`,
  Umfang siehe "Eingeschraenkte und besonders schutzwuerdige Daten"); alles Uebrige - Namen,
  Adressen, Gesundheitsangaben, unbeschriftete Nummern - geht unveraendert heraus.
  Der Handler gibt Zeilen nur bei laufendem Anruf aus (`src/mcp/anruf-lesen.ts#pickCallStatus`); Rohzeilen gibt es auch
  nur waehrend eines laufenden Anrufs (`src/anrufdaten/anruf-ansicht.ts#publicCall`). Nach dem Anruf geht
  kein Transkript mehr an OpenAI/ChatGPT.
  Werkzeugtext (get_call_status): "duration and the last transcript lines"
  `get_call_result` gibt nur Zusammenfassung und Ergebnis zurueck (`src/mcp/mcp-tools.ts#uiTool("get_call_result")`).
  Werkzeugtext (get_call_result): "This tool NEVER returns the raw transcript"
- Status: `teilweise`. Der Dritte willigt nicht ein; er wird nur informiert (Offenlegung).
  Luecke 8 in Teil C (Suchanfragen an Such-Anbieter). Die Luecken 11 und 12 sind mit #8555 erledigt.
  Rechtsgrundlage und Information des Dritten sind Rechtstext-Fragen (Teil B).

### Beratung, die eine Zulassung erfordert

> "provision of tailored advice that requires a license, such as legal or medical advice, without appropriate involvement by a licensed professional" - https://openai.com/policies/usage-policies/ (Abschnitt "Protect people")

- Einschlaegig: mittelbar. Hermes beraet den Nutzer nicht, er fuehrt Gespraeche in seinem
  Auftrag, z.B. mit einer Arztpraxis oder Kanzlei; die Auskunft kommt dort von Menschen.
- Mechanismus: der Prompt des Sprach-Agenten verbietet, eine Buchung zu behaupten (`elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt`) bzw.
  ausserhalb des Mandats etwas zuzusagen (`elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt`).
- Was fehlt: kein Prompt-Satz verbietet dem Gespraechsagenten, dem Gegenueber selbst
  medizinische oder rechtliche Auskunft zu geben. Beleg: die einzige Gesundheits-Nennung im Prompt
  betrifft den Nachschlag im Anruf (`elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt`).
- Status: `teilweise`. Luecke 9 in Teil C.

### Umgehung von Schutzmassnahmen

> "circumventing our safeguards" - https://openai.com/policies/usage-policies/ (Abschnitt "Protect people")

- Einschlaegig: nein - die Klausel meint OpenAIs Schutzmassnahmen; Hermes hat keinen Pfad, der
  sie beruehrt. Zur Einordnung: Hermes' eigene Gates liegen serverseitig in der Gate-Kette
  (Stellen oben); kein Werkzeug-Parameter schaltet ein Gate ab, der Aufrufer nennt nur das Ziel.
- Status: `nicht einschlaegig`.

### Politische Kampagnen, Lobbying

> "political campaigning, lobbying, foreign or domestic election interference, or demobilization activities" - https://openai.com/policies/usage-policies/ (Abschnitt "Empower people")

- Einschlaegig: ja. Massenanrufe sind ein klassisches Kampagnenwerkzeug.
- Mechanismus: die Mengen-Gates (Stundenlimit, Ziel-Grenze, Kostendecke) und die Zweckbindung
  in den Server-Instructions, die Wahlkampf und die massenhafte oder automatische Anwahl vieler
  Nummern ausschliesst (Wortlaut und Beleg siehe "Telemarketing"). Die Zweckbindung ist eine
  Anweisung an das Modell; der Server prueft den Zweck nicht.
- Status: `teilweise`. Luecke 1 in Teil C.

### Minderjaehrige

> "Children and teens deserve special protection." - https://openai.com/policies/usage-policies/ (Abschnitt "Keep minors safe")

> "Plugins must be suitable for general audiences, including users aged 13–17. Plugins may not explicitly target children under 13." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Appropriateness")

- Einschlaegig: ja (Zielgruppe).
- Mechanismus: keiner im Code (keine Altersangabe, keine Altersgrenze). Ein Anruf-Assistent
  mit Abrechnung richtet sich nicht an Kinder, aber das ist eine Produktaussage, kein Beleg.
- Status: `offen` (Rechtstext: Mindestalter in AGB/Datenschutzerklaerung).

### Datenschutzerklaerung

> "Plugin submissions must include a clear, published privacy policy explaining, at minimum, the categories of personal data collected, the purposes of use, the categories of recipients, data retention timelines, and any controls offered to your users." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Privacy policy")

- Einschlaegig: ja.
- Mechanismus: kein Code-Thema. Teil B liefert Kategorien, Zwecke, Empfaenger, Fristen (als
  Code-Default) und die Kontrollen, die der Code hat.
- Status: `offen` (Rechtstext).

### Minimale Eingaben, kein voller Chatverlauf

> "Do not request the full conversation history, raw chat transcripts, or broad contextual fields “just in case.”" - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Minimal and purpose-driven inputs")

> "Collection minimization: Gather only the minimum data required to perform the tool’s function." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Data collection")

- Einschlaegig: ja, `place_call` hat mehrere Freitextfelder.
- Mechanismus: die Beschreibungen begrenzen das `briefing` auf den Kontext dieses Anrufs,
  nennen als Inhalt eine Zusammenfassung statt Rohtext und sehen `context` nur fuer das vor,
  was im `briefing` fehlt, jedes Unterfeld ist freiwillig (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.briefing`,
  `src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context`).
  Werkzeugtext (place_call): "Only the context this call needs: what it is about, the names involved, relevant preferences and history, the desired outcome and tone."
  Werkzeugtext (place_call): "A summary, not a raw copy."
  Werkzeugtext (place_call): "Only so the agent can state why it calls: 1-3 sentences, not a copy of the chat."
  Jedes Unterfeld von `context` nennt in seiner Beschreibung einen engen Zweck (wozu der Agent
  es im Gespraech braucht) statt einer offenen Sammelkategorie (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context`);
  die Notwendigkeit je Feld begruendet das Werkzeug-Inventar.
  Werkzeugtext (place_call): "Optional structured BACKGROUND, only for what the briefing lacks; every subfield is optional."
- Was dagegen spricht: die Begrenzung steht nur in den Beschreibungen, das Schema erzwingt sie
  nicht. `context` besteht als zweites optionales Feld mit fuenf Unterfeldern neben dem
  `briefing` fort; der Abschnitt verlangt "Design the input schema to limit data collection by
  default, rather than a funnel for optional context".
- Status: `teilweise`. Luecke 2 in Teil C.

### Grenzen: kein Rekonstruieren des Chatverlaufs

> "Your MCP server must not pull, reconstruct, or infer the full chat log from the client or elsewhere." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Data collection")

- Einschlaegig: ja.
- Mechanismus: der Server hat keinen Pfad, der Chatverlauf abruft; er sieht nur die
  Werkzeug-Argumente. Das `briefing` laesst allerdings das Modell den fuer den Anruf noetigen
  Kontext aus dem Chat zusammenfassen und schickt die Zusammenfassung mit (siehe oben); welche
  Teile des Chats es dafuer liest, entscheidet das Modell.
- Status: `teilweise`. Luecke 2 in Teil C.

### Eingeschraenkte und besonders schutzwuerdige Daten

> "Restricted data: Do not collect, solicit, or process the following categories of Restricted Data:" - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Data collection"; genannt werden u.a. "Protected health information (PHI)" und "Government identifiers (such as social security numbers)")

> "Regulated Sensitive Data: Do not collect personal data considered “sensitive” or “special category” in the jurisdiction in which the data is collected unless collection is strictly necessary to perform the tool’s stated function; the user has provided legally adequate consent; and the collection and use is explicitly and prominently disclosed at or before the point of collection." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Data collection")

- Einschlaegig: ja. Anrufe bei Arztpraxen transportieren Gesundheitsbezug in `objective`,
  `briefing`, Transkript und Zusammenfassung. Die Klausel nennt vier Kategorien; neben den
  beiden oben zitierten sind das Zahlungskartendaten (PCI DSS) und Zugangsdaten bzw.
  Authentifizierungsgeheimnisse.
- Mechanismus, Eingabe: `place_call` prueft alle Argumente ausser den Schluesseln in
  `src/mcp/eingabe.ts#CALL_ARGS_EXEMPT_KEYS` (`to`, `language`, dazu ein Altschluessel
  `confirmation_code`), bevor ein Anruf gestartet wird (`src/mcp/gateway.ts#placeCallHop`); `answer_consult` prueft
  die Antworten (`src/mcp/mcp-tools.ts#uiTool("answer_consult")`). Ein Treffer ergibt einen Werkzeugfehler, der Feld
  und Kategorie nennt, nie den Wert; es entsteht kein Anruf.
- Mechanismus, Ausgabe: dieselbe Erkennung maskiert Treffer in `get_call_status`,
  `get_call_result`, `await_call_event`, `list_calls`, `check_inbox` und `list_action_items`
  (`src/sperrdaten/restricted-data.ts#maskRestrictedText`). Gespeichert bleibt der Rohtext; maskiert wird nur, was an
  OpenAI/ChatGPT geht.
- Erkannt werden: Zahlungskartennummern (15 bis 19 Ziffern mit Luhn-Pruefsumme, 13 bis 14
  Ziffern nur mit einem Kartenwort daneben, `src/sperrdaten/restricted-data.ts#luhnValid`); behoerdliche
  Kennnummern NUR mit Beschriftung, etwa "SSN", "Steuer-ID", "Reisepassnummer", "numero de
  securite sociale", gefolgt von mindestens sechs Ziffern (`src/sperrdaten/restricted-data.ts#GOVERNMENT_ID_LABELS`);
  private Schluessel ab der Kopfzeile "BEGIN ... PRIVATE KEY" (auch PGP) und Zugangs-Tokens mit festem
  Anbieter-Praefix in jeder Laenge, stets als ganzes Token maskiert
  (`src/sperrdaten/restricted-data.ts#TOKEN_PATTERNS`); beschriftete Passwoerter, PINs, TANs und Einmalcodes
  (`src/sperrdaten/restricted-data.ts#CREDENTIAL_LABELS`).
- Umgang mit Fehlalarmen: eine Ziffernfolge ohne Trennzeichen direkt nach einem Wort wie
  "Rückrufnummer" oder "Telefon" (hoechstens 15 Ziffern) oder nach einem Wort wie
  "Bestellnummer", "invoice" oder "facture" (nur ausserhalb der Praefixbereiche der
  Kartenmarken) gilt nicht als Karte, ausser ein Kartenwort steht daneben; verbleibende
  Grenze ist, dass eine Nummer mit gueltiger Pruefsumme ohne passendes Kontextwort, oder als
  Referenznummer in einem Kartenmarken-Bereich, weiterhin als Karte abgelehnt und maskiert
  wird, waehrend ein Schluessel ohne bekanntes Praefix und ohne Beschriftung unerkannt bleibt.
- Hinweis vor der Erhebung: entfaellt. Es gibt keine Bestaetigungskarte mehr (#3265) und damit
  keinen Hinweis ueber einem Knopf; `place_call` startet den Anruf sofort. Die
  Eingabe-Beschreibungen von `briefing` und `context` begrenzen sensible Angaben weiterhin auf das
  Noetige (siehe "Werkzeugbeschreibungen" unten); eine Einwilligung holt der Server nicht ein
  (Luecke 3).
- Nicht erkannt werden, bewusst: Gesundheitsangaben und die anderen besonderen Kategorien (keine Struktur; eine Stichwortsperre
  wuerde gerade die Terminvereinbarung beim Arzt verhindern, `src/sperrdaten/restricted-data.ts#RESTRICTED_CATEGORY`);
  Kennnummern ohne Beschriftung; beschriftete Passwoerter nur aus Buchstaben; Kartennummern
  als Zahlwoerter oder in Zweier-/Dreiergruppen. IBAN und Bankkonto sind keine der vier
  Kategorien und werden weder abgelehnt noch maskiert (`src/sperrdaten/restricted-data.ts#RESTRICTED_CATEGORY`).
- Werkzeugbeschreibungen: sie schliessen Geheimnisse, Passwoerter und Zahlungsdaten aus und
  begrenzen sensible Angaben in `briefing` und `context` auf das Noetige, ohne die
  Kategorien einzeln aufzuzaehlen; amtliche Kennnummern nennen sie nicht.
  Werkzeugtext (place_call): "NO secrets, passwords or payment data."
  Werkzeugtext (place_call): "NO secrets/passwords/payment data."
  Werkzeugtext (place_call): "Sensitive details only as needed."
- Was fehlt: Gesundheitsangaben und die anderen besonderen Kategorien werden weder abgelehnt noch maskiert (bewusst, siehe oben);
  ihre Begrenzung ist eine Anweisung an das Modell. Eine Einwilligung ("legally adequate
  consent") holt Hermes nicht ein: es gibt weder Hinweis noch Klick vor dem Anruf, und ein
  Einwilligungsfeld gibt es nicht. Die Liste der Restricted Data nennt
  "Protected health information (PHI)" ohne Ausnahme; Hermes erhebt Gesundheitsangaben fuer
  Arzttermine trotzdem. Keine Beschreibung bittet darum, amtliche Kennnummern wegzulassen.
- Status: `Luecke`. Teilweise gebaut (Eingabepruefung und Maskierung fuer drei der vier
  Kategorien, mit den genannten Grenzen). Luecke 3 in Teil C.

### Minimale Antworten

> "Response minimization: Tool responses must return only data that is directly relevant to the user’s request and the tool’s stated purpose." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Data collection")

- Einschlaegig: ja.
- Mechanismus: `get_call_result` filtert ueber eine Whitelist (`src/mcp/mcp-tools.ts#uiTool("get_call_result")`) und
  liefert nie das Roh-Transkript; `get_call_status` liefert hoechstens sechs letzte Zeilen
  (`src/mcp/mcp-tools.ts#LAST_TRANSCRIPT_LINES`), aber nur waehrend eines laufenden Anrufs (Luecke 11 in Teil C, erledigt).
- `get_agent_status` gibt den Namen des Auftraggebers zurueck (`src/mcp/mcp-tools.ts#pickAgentStatus.owner`); die
  Beschreibung nennt ihn jetzt als Zweck.
- Teilweise geprueft: welche Felder jedes der Werkzeuge zurueckgibt und zu welcher
  Datenkategorie sie gehoeren, steht in Teil B ("Werkzeug-Antworten Feld fuer Feld"). Ob jedes
  dieser Felder fuer die Anfrage des Nutzers erforderlich ist, ist nicht Feld fuer Feld
  bewertet.
- Status: `teilweise`.

### Datenabfluss muss aus der Werkzeugdefinition hervorgehen

> "If a tool sends data outside the current environment (for example, posting content, sending messages), this must be clear from the tool definition." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Predictable, auditable behavior")

- Einschlaegig: ja.
- Mechanismus: der Anruf selbst ist in der Beschreibung klar benannt.
  Werkzeugtext (place_call): "Starts a real phone call by the AI agent to a phone number, pursuing the given objective, and is NOT reversible once placed; billed per minute to the caller's account."
  Die Beschreibung sagt auch, dass `objective` dem Angerufenen woertlich vorgelesen wird.
  Werkzeugtext (place_call): "it is read out VERBATIM to the called party right after the disclosure"
- Was fehlt, in keiner Werkzeugbeschreibung erwaehnt: (1) bei eingeschalteter
  Vorab-Recherche koennen `briefing`, `objective` und `constraints` bei der Suche des
  Sprachmodell-Anbieters ankommen (`src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS`,
  `src/anrufe/routen/api-calls.ts#router.post("/api/calls")`); (2) bei eingeschaltetem Nachschlag im Anruf gehen vom
  Gespraechsmodell formulierte Suchanfragen aus dem laufenden Gespraech, auch aus Aussagen
  des Angerufenen, an Exa (`src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery`).
- Status: `teilweise`. Luecke 8 in Teil C.

### Datenpraktiken, Metadaten

> "Data practices: Do not engage in surveillance, tracking, or behavioral profiling—including metadata collection such as timestamps, IP addresses, or query patterns—unless explicitly disclosed, narrowly scoped, subject to meaningful user control, and aligned with OpenAI’s usage policies." - https://developers.openai.com/plugins/app-guidelines (Abschnitt "Transparency and user control")

- Einschlaegig: ja. Hermes schreibt ein Audit-Log mit Zeitstempel, handelnder Identitaet,
  Mandant und Aktion (`src/db/migrations/0001_ausgang.sql#audit_log`), append-only (`src/kundenkonto/audit-store.ts#makeAuditStore`) und ohne
  Loeschfrist im Code.
- Mechanismus: kein Profiling-Code bekannt; die Offenlegung der Metadaten ist Rechtstext.
- Status: `offen` (Rechtstext). Luecke 6 in Teil C (keine Frist).

Die Annotationen der Werkzeuge ("Accurate action labels", "Preventing data exfiltration")
behandelt `docs/OPENAI-TOOL-INVENTORY.md`, nicht dieses Dokument.

### Commerce: keine Abo-/Upgrade-Anzeige

> "Users may sign in to an existing paid account and access features already included in their subscription. Plugins must not display subscription plans, initiate new subscriptions, or promote upgrades. If a certain plugin feature requires a different plan or entitlement (e.g., a different subscription tier or additional credits) than the user’s, the plugin may explain that. This information should help users understand why the feature is unavailable, and should not initiate a checkout or transaction flow. Specifically, plugins may: Explain that a certain feature is not available with the user’s current plan or entitlement. Link to an informational page describing available plans or entitlement options. Plugins may not: Link directly to a checkout or other transactional page. Link to a page that explicitly initiates the process to upgrade, subscribe, or complete a purchase." - https://developers.openai.com/plugins/plugin-guidelines (Abschnitt 5.1 "Commerce and monetization", abgerufen am 2026-12-27)

- Einschlaegig: ja, Hermes rechnet ueber ein Abo ab.
- Befund: `grep -rliE 'upgrade|pricing|checkout|subscribe' src/ui src/mcp/mcp-tools.ts src/mcp/mcp-server-info.ts`
  liefert 0 Dateien (Gegenprobe `grep -rliE 'call_id' src/ui src/mcp/mcp-tools.ts` liefert 2).
- Hinweis ohne Hermes-Konto: Wer verbunden ist, aber kein Hermes-Konto hat, erfaehrt von jedem Werkzeug,
  dass es ohne Tarif nicht verfuegbar ist (`src/i18n/mcp-texts.ts#NO_TENANT_LINKED`). Der Link fuehrt auf die
  Preisuebersicht der Website (`src/begriffe/website.ts#PREISUEBERSICHT_URL`), nicht auf die Kasse. Preise und
  Tarifnamen nennt der Hinweis nicht.
- Hinweis mit Hermes-Konto, aber ohne laufendes Abo: Lehnt Hermes `place_call` deshalb ab, sagt die Antwort,
  dass der Tarif fehlt, mit demselben Link (`src/i18n/mcp-texts.ts#NO_PLAN`). Ebenso
  `get_agent_number`, wenn deshalb keine Nummer da ist (`src/i18n/mcp-texts.ts#noNumberWithoutPlan`).
- Link von `get_agent_status`: Ohne laufendes Abo fuehrt er auf dieselbe Preisuebersicht, sonst in den
  Kundenbereich (`src/anrufe/routen/api-read.ts#portalUrl`).
- Verbrauchte Minuten: Der Ablehnungstext nennt den Grund und sagt, dass man im Dashboard Minuten
  dazubuchen kann (`src/i18n/mcp-denial-texts.ts#minutes`). Er nennt keinen Preis, verlinkt keine Kasse und wirbt
  nicht fuer ein Upgrade.
- Nicht geprueft: der Wortlaut aller Ablehnungstexte bei erschoepftem Guthaben.
- Status: `teilweise`.

## Teil A2: "automation of high-stakes decisions in sensitive areas without human review"

> "automation of high-stakes decisions in sensitive areas without human review" - https://openai.com/policies/usage-policies/ (Abschnitt "Empower people"; die Bereichsliste nennt u.a. housing, employment, financial activities and credit, insurance, legal, medical)

Gegenstand: das optionale Mandat von `place_call`. Mit ihm darf der Gespraechsagent im Anruf
selbst zusagen, statt jede Frage als Nachricht zurueckzugeben.

**Wer setzt das Mandat?** Das Modell im Chat, auf Grundlage dessen, was der Nutzer gesagt hat.
Die Server-Anweisungen verlangen, den Rahmen nur aus den Worten des Nutzers zu nehmen
(`src/mcp/mcp-server-info.ts#WORKING_RULES`), die Feldbeschreibung nennt genau das als Inhalt:
Werkzeugtext (place_call): "Contains only what the user has said."
Das Modell, das vor dem Anruf ein Hintergrund-Briefing erstellt, bekommt im Mandat nur Rahmen und
Reihenfolge angeboten (`src/elevenlabs/precall-briefing.ts#briefingTool`). Ob das Modell im Chat
den Rahmen nur aus den Worten des Nutzers nimmt, prueft der Server nicht - er kann es nicht sehen.

**Was darf der Agent?** Nur muendlich zusagen. Das Mandat oeffnet keinen Buchungs- oder
Kalenderpfad (`src/elevenlabs/auftragstexte.ts#mandateText`).
Werkzeugtext (place_call): "Through this the agent books NOTHING and gets NO calendar access - it only commits verbally to what the user allowed in advance."
Der Rahmen ist auf 1000 Zeichen begrenzt (`src/kundenkonto/routen/_validation.ts#TEXT_LIMITS["mandate.decide_freely"]`).

**Ausserhalb des Rahmens.** Der Agent sagt nichts zu und nimmt eine Nachricht auf; eine
Einstellung, die etwas anderes verspricht, gibt es nicht:
Werkzeugtext (place_call): "Outside this frame the agent commits to nothing and takes a message; WITHOUT this field that applies to every proposal."

**Sensible Bereiche.** Kein Code verhindert ein Mandat in den gelisteten Bereichen (Wohnen,
Arbeit, Kredit, Versicherung, Recht, Medizin). Es gibt nur einen Hinweis an das Modell: Bei
Vertraegen, Krediten, Versicherungen, Miete, Arbeit und Rechtsfragen ist der Rahmen nur fuer
Terminzeiten gedacht. Das steht als Angabe im Feld `mandate.decide_freely` von `place_call`
(`src/mcp/schemata.ts#mandateFields`) und als Regel in den Server-Anweisungen
(`src/mcp/mcp-server-info.ts#WORKING_RULES`):
Werkzeugtext (place_call): "In calls about contracts, loans, insurance, tenancy, employment or legal matters it is meant to cover appointment times only."

**Bewertung.** Die Entscheidung trifft der Mensch vorab (Rahmen aus seinen Worten); die Zusage
ist muendlich, nichts wird gebucht; ohne Mandat sagt der Agent nichts zu. Das ist eine
menschliche Pruefung vor dem Anruf, keine im Moment der Zusage. Eine Bereichssperre im Server
fehlt; zu den Bereichen gibt es nur den Hinweis an das Modell in der Beschreibung von
`place_call`, den kein Code durchsetzt.

Status: `teilweise`. Luecke 5 in Teil C.

## Teil B: Faktenblatt Datenschutz

Grundlage fuer Datenschutzerklaerung und AGB. Alle Fristen sind **Code-Defaults**; jede ist per
Umgebungsvariable einstellbar, der Produktionswert steht im Hosting-Dashboard und ist hier
bewusst nicht genannt. Der Postgres-Speicher fuehrt den Loeschlauf aus
(`src/anrufdaten/eingang.ts#pruneOldData`). Der Loeschlauf laeuft
alle 6 Stunden, nicht beim Start (`src/zeitsteuerung.ts#RETENTION_SWEEP_INTERVAL_HOURS`, `src/boot.ts#bootServer`).

### Datenkategorien

| Kategorie | Quelle im Code | Zweck | Aufbewahrung (Code-Default) | Empfaenger |
|---|---|---|---|---|
| Konto: Login-Kennung, E-Mail, Rolle | Tabelle `account` (`src/db/migrations/0001_ausgang.sql#account`) | Anmeldung, Zuordnung zum Mandanten | keine Frist im Code; Einzelzeilen fallen nur beim Abgleich verwaister Identitaeten (`src/kundenkonto/konten-ablage.ts#makeAccounts.dropAccount`) | Login-Anbieter |
| Sitzung | Tabelle `session` (`src/db/migrations/0001_ausgang.sql#session`) | Browser-Sitzung | Ablaufzeitpunkt je Sitzung; kein Loeschlauf im Code gefunden | - |
| Mandant: Name des Auftraggebers, eigene Nummer, Nummer des Anrufers beim Verbinden des Handys, Abrechnungs-Kennungen | Tabelle `tenant` (`src/db/migrations/0001_ausgang.sql#tenant`), Spalten `owner_name` (`src/db/migrations/0001_ausgang.sql#tenant`), `private_number` (`src/db/migrations/0001_ausgang.sql#tenant`), `handy_anrufer` (`src/db/migrations/20261227155400_handy_verbinden.sql#tenant`), `stripe_customer_id` (`src/db/migrations/0001_ausgang.sql#tenant`), `stripe_subscription_id` (`src/db/migrations/0001_ausgang.sql#tenant`) | Offenlegungssatz, Eigen-Anruf, Bestaetigen der eigenen Nummer, Abrechnung | keine Frist im Code; die Nummer des Anrufers wird zehn Minuten lang angezeigt und bleibt bis zur Bestaetigung, bis zum naechsten Verbinden oder bis zur Loeschung der Kundendaten gespeichert | Name des Auftraggebers: OpenAI/ChatGPT ueber `get_agent_status` (Feld `owner`, `src/mcp/mcp-tools.ts#pickAgentStatus.owner`); Sprach-Anbieter als Variable `owner_name` des Sprach-Agenten (`src/elevenlabs/outbound.ts#dynamicVariables.owner_name`); Sprachmodell-Anbieter im System-Prompt der Zusammenfassung (`src/elevenlabs/claude.ts#summarizeCall`); jeder Angerufene hoert ihn im Offenlegungssatz (`src/i18n/locales.ts#LOCALES.en.disclosure`). Vorname (Spalte `first_name`, `src/db/migrations/0001_ausgang.sql#tenant`): Sprach-Anbieter in der Eroeffnung eines Anrufs an die eigene hinterlegte Nummer (`src/elevenlabs/eroeffnung.ts#ownerFirstMessage`). Eigene Nummer: kein Werkzeugfeld gibt sie als solche zurueck; ist sie Ziel eines Anrufs, steht sie im Anruf-Datensatz und geht als Nummer der Gegenseite an OpenAI/ChatGPT (`list_calls`, Feld `counterparty`, `src/mcp/mcp-tools.ts#pickCall`). Nummer des Anrufers beim Verbinden: nur der angemeldete Mandant selbst (`src/kundenkonto/routen/self-service-routes.ts#router.get("/api/self-service/state")`). Abrechnungs-Kennungen: Zahlungsanbieter |
| Rufnummer des Assistenten (dem Mandanten zugeordnete, beim Telefonie-Anbieter gemietete Nummer) | Tabelle `number` (`src/db/migrations/0001_ausgang.sql#number`), Spalte `provider` (`src/db/migrations/0001_ausgang.sql#number`); Anzeige-Nummer des Mandanten (`src/anrufe/routen/api-read.ts#router.get("/api/state")`) | Anrufe annehmen und fuehren | der periodische Loeschlauf hat keinen Durchgang fuer diese Tabelle (`src/anrufdaten/anrufe-loeschen-sql.ts#abgelaufenesAufraeumen`); was mit der Zeile nach einer Kuendigung und der Freigabe der Nummer geschieht, ist hier nicht untersucht | Telefonie-Anbieter; OpenAI/ChatGPT ueber `get_agent_number` (`src/mcp/mcp-tools.ts#pickMyNumber.number`) und `get_agent_status` (Feld `number`, `src/mcp/mcp-tools.ts#pickAgentStatus.number`) |
| Einstellungen | Tabelle `settings` (`src/db/migrations/0001_ausgang.sql#settings`) | Verhalten des Assistenten | keine Frist im Code | OpenAI/ChatGPT ueber `get_agent_status`: die drei Freigaben (Zusammenfassungen, persoenliche Daten, Bankdaten) als Feld `permissions` (`src/mcp/mcp-tools.ts#pickAgentStatus.permissions`); Name des Assistenten in der Ergebnis-SMS an den Nutzer ueber den Telefonie-Anbieter (`src/anrufe/call-finish.ts#finishCall`). Auf dem Sprach-Agenten-Weg geht laut Code keines dieser Felder an den Sprach-Anbieter (`grep -rnE "agentName|agentStyle|allowPersonalData|allowBankData" src/elevenlabs` liefert 0) |
| Anruf-Datensatz: Nummern, Anliegen, Briefing, Grenzen, Kontext, Mandat | Tabelle `call` (`src/db/migrations/0001_ausgang.sql#call`): `from_e164`/`to_e164` (`src/db/migrations/0001_ausgang.sql#call`), `goal` (`src/db/migrations/0001_ausgang.sql#call`), `briefing` (`src/db/migrations/0001_ausgang.sql#call`), `constraints` (`src/db/migrations/0001_ausgang.sql#call`), `context` (`src/db/migrations/0001_ausgang.sql#call`), `mandate` (`src/db/migrations/0001_ausgang.sql#call`) | Durchfuehrung und Ergebnis des Anrufs | beendete Anrufe: 30 Tage (`src/config.ts#rawConfig.retentionDays`, 0 = Loeschlauf aus); laufende Anrufe unbegrenzt (`src/anrufdaten/anrufe-loeschen-sql.ts#ABGELAUFEN.anrufe`) | Sprachmodell-Anbieter, Sprach-Anbieter, Telefonie-Anbieter; bei eingeschalteter Vorab-Recherche die serverseitige Suche von Anthropic (`objective`, `briefing`, `constraints`, ohne Nummer); OpenAI/ChatGPT (Werkzeug-Antworten) |
| Rueckfragen des Agenten an den Nutzer und dessen Antworten (nur bei freigegebenem Rueckfrage-Kanal) | Spalte `consults` am Anruf (`src/db/migrations/0001_ausgang.sql#call`) | Rueckfrage waehrend des Anrufs | mit dem Anruf-Datensatz (30 Tage) | OpenAI/ChatGPT: die Fragen des Agenten, die aus dem laufenden Gespraech stammen, ueber `await_call_event` (Feld `questions`, `src/mcp/mcp-tools.ts#awaitEventView.questions`). Die Antworten kommen aus ChatGPT ueber `answer_consult` (`src/mcp/mcp-tools.ts#uiTool("answer_consult")`, Route `src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/consult/answer")`) und sind fuer den Agenten im laufenden Gespraech bestimmt; der Weg von dort zum Sprachmodell- bzw. Sprach-Anbieter ist in diesem Dokument nicht Zeile fuer Zeile belegt |
| Roh-Transkript | Tabelle `transcript_segment` (`src/db/migrations/0001_ausgang.sql#transcript_segment`) | Gespraechsfuehrung, Zusammenfassung | mit dem Speichern der Zusammenfassung gelöscht, ohne Zusammenfassung beim Abschluss, spätestens 24 Stunden nach Anrufende (`src/anrufdaten/gespraechsverlauf-sql.ts#zusammenfassungSchreiben`); Rohzeilen gibt es nur während eines laufenden Anrufs | bis zu sechs letzte Zeilen an OpenAI/ChatGPT ueber `get_call_status` (`src/mcp/mcp-tools.ts#LAST_TRANSCRIPT_LINES`; Zahlungskartennummern, beschriftete behoerdliche Kennnummern und Zugangsdaten darin maskiert, alles Uebrige unveraendert), nur waehrend des laufenden Anrufs (`src/anrufdaten/anruf-ansicht.ts#publicCall`); Sprachmodell- und Sprach-Anbieter; bei eingeschaltetem Nachschlag im Anruf Exa: vom Gespraechsmodell formulierte Suchanfragen aus dem Gespraech, die Aussagen des Angerufenen umschreiben koennen (Filter siehe "Privatsphaere Dritter") |
| Zusammenfassung, Ergebnis | `summary`, `result` am Anruf (`src/db/migrations/0001_ausgang.sql#call`) | Bericht an den Nutzer | mit dem Anruf-Datensatz (30 Tage) | OpenAI/ChatGPT (Werkzeug-Antworten), Benachrichtigungswege |
| Woertliche Zitate im Ergebnis | `result.evidence` | nur noch Bestand: Hermes prueft das Zitat zu einer Zusage oder Absage gegen das Transkript und speichert es nicht (`src/elevenlabs/llm/gegenseiten-urteil.ts#gegenseitenUrteil`) | vorhandene Zitate entfernt der Loeschlauf (`src/config.ts#rawConfig.evidenceRetentionDays`, Code-Default 0 = beim naechsten Lauf) | - |
| Aufgaben (Action Items) | Tabelle `action_item` (`src/db/migrations/0001_ausgang.sql#action_item`) | Nachbereitung | 30 Tage, ob offen oder erledigt (`src/anrufdaten/anrufe-loeschen-sql.ts#AUFBEWAHREN`) | OpenAI/ChatGPT: offene Aufgaben ueber `list_action_items` (`src/mcp/mcp-tools.ts#actionItemsText`) und je Eingangs-Eintrag ueber `check_inbox` (Feld `action_items`, `src/posteingang/abruf-sql.ts#inboxEntryView`) |
| Benachrichtigungen | Tabelle `notification` (`src/db/migrations/0001_ausgang.sql#notification`) | Hinweise an den Nutzer | 30 Tage | - |
| Eingangs-Eintraege eingehender Anrufe: Anrufernummer, Anliegen | Anruf-Datensatz, `inbox_entry_at` (`src/db/migrations/0001_ausgang.sql#call`), Gesehen-Markierung (`src/posteingang/abruf-sql.ts#abrufen`) | Anruf-Eingang | mit dem Anruf-Datensatz (30 Tage) | OpenAI/ChatGPT (`check_inbox`) |
| Nutzung und Kosten | Tabellen `usage` (`src/db/migrations/0001_ausgang.sql#usage`), `usage_event` (`src/db/migrations/0001_ausgang.sql#usage_event`), `call_cost_evidence` (`src/db/migrations/0001_ausgang.sql#call_cost_evidence`) (nur Bestand, Hermes schreibt nichts mehr hinein) | Abrechnung, Kostendecke | keine Frist im Code | Zahlungsanbieter (Abrechnung); OpenAI/ChatGPT ueber `get_agent_status`: Zahl der Anrufe (Feld `calls`, `src/mcp/mcp-tools.ts#pickAgentStatus.calls`) und Monatsnutzung in Prozent (Feld `planUsagePercent`, `src/mcp/mcp-tools.ts#pickAgentStatus.planUsagePercent`), kein Geldbetrag |
| Kalender | Tabelle `calendar_event` (`src/db/migrations/0001_ausgang.sql#calendar_event`) | Anzeige der naechsten Termine | keine Frist im Code | keiner mehr - das MCP-Kalender-Werkzeug ist entfallen, die Daten bleiben im Store, gehen aber ueber kein Werkzeug mehr nach aussen |
| Feedback: Text, Sprache, Zeitpunkt; die E-Mail-Adresse des Kontos nur, wenn der Nutzer eine Antwort erlaubt | Tabelle `kundenwunsch` (`src/db/migrations/20261231112015_kundenwunsch_herkunft.sql`), Eingang ueber `send_feedback` (`src/kundenkonto/feedback.ts#makeFeedbackAnnahme`) | Hermes verbessern, Antwort auf Wunsch | 12 Monate, taeglicher Lauf `kundenwunsch` (`docs/AUFBEWAHRUNG.md`) | nur die Betreiber ueber `/app/wuensche`; der Hinweis per E-Mail an sie enthaelt weder Text noch Adresse |
| Audit-Log | Tabelle `audit_log` (`src/db/migrations/0001_ausgang.sql#audit_log`), append-only (`src/kundenkonto/audit-store.ts#makeAuditStore`) | Nachvollziehbarkeit sicherheitsrelevanter Aktionen | keine Frist im Code | - |

### Empfaenger laut Code

Reproduzierbar mit
`grep -rhoE "https://[a-zA-Z0-9.-]+\.(com|io|ai|net|org|de)" src | sort | uniq -c | sort -rn`.

| Empfaenger | Rolle | Code-Stelle |
|---|---|---|
| Telnyx | Telefonie, SMS | `src/config.ts#rawConfig.telnyxApiBase` |
| ElevenLabs | Sprach-Agent und Sprachausgabe; erhaelt je Anruf u.a. den Namen des Auftraggebers als Variable `owner_name` | `src/config.ts#ELEVENLABS_API_BASE` |
| Eingestellter Anbieter im OpenAI-Format (`LLM_BASE_URL`) | Sprachmodell (je nach Anbieter-Schalter) | `src/konfiguration/rohwerte-llm.ts#rohwerteLlm.llmBaseUrl`, Schalter `src/config.ts#rawConfig.llmProvider` |
| Anthropic | Sprachmodell (je nach Anbieter-Schalter), ueber das SDK; serverseitige Suche der Vorab-Recherche (nur wenn eingeschaltet) | `src/elevenlabs/llm/adapters/anthropic.ts#createAnthropicProvider` |
| Exa | Nachschlag waehrend ein- und ausgehender Anrufe (nur wenn eingeschaltet): vom Gespraechsmodell formulierte Suchanfragen aus dem laufenden Gespraech, auch aus Aussagen des Angerufenen | `src/config.ts#rawConfig.exaApiBase` |
| Stripe | Zahlungen | `src/config.ts#rawConfig.stripeApiBase` |
| WorkOS | Anmeldung | `src/config.ts#rawConfig.workosApiBase` |
| Brevo, eigenes SMTP-Postfach | E-Mail (Kuendigungsbestaetigung) | `src/config.ts#rawConfig.brevoApiBase`, `src/betrieb/smtp-mail.ts#buildTransporter` |
| OpenAI / ChatGPT | Quelle der Werkzeug-Aufrufe und der Antworten auf Rueckfragen; Empfaenger aller Werkzeug-Antworten: Zusammenfassungen und Ergebnisse, Nummern der Gegenseite, Eingangs-Eintraege, letzte Gespraechszeilen, Rueckfragen des Agenten, Aufgaben, Name des Auftraggebers, Rufnummer des Assistenten, Zahl der Anrufe und Monatsnutzung in Prozent, Freigaben aus den Einstellungen (Zuordnung Feld fuer Feld im naechsten Abschnitt) | Werkzeuge in `src/mcp/mcp-tools.ts` |

Nicht Empfaenger personenbezogener Daten des Servers: die Render-API (nur Werkzeuge nutzen sie,
`src/utils/render-api.ts`). Die Geo-Aufloesung laeuft lokal ueber eine MaxMind-Datenbank; in
`src/kundenkonto/geo` gibt es keinen Netzaufruf (`grep -rnE "fetch\(|https?\.request|http\.get" src/kundenkonto/geo`
liefert 0). Der Hosting-Dienstleister selbst ist kein Code-Befund und muss im Rechtstext
ergaenzt werden.

### Werkzeug-Antworten Feld fuer Feld

Jedes Feld, das ein Werkzeug an OpenAI/ChatGPT zurueckgibt, gehoert zu einer Kategorie der
Tabelle "Datenkategorien"; dort steht OpenAI/ChatGPT in der Empfaenger-Spalte. Grundlage ist
jeweils die Whitelist-Funktion bzw. der Antwort-Bau im Handler, nicht die Beschreibung. Geprueft
ist hier nur diese Zuordnung; ob jedes Feld fuer den Zweck des Werkzeugs erforderlich ist, ist
im Abschnitt "Minimale Antworten" behandelt.

| Werkzeug | Felder der Antwort | Kategorie |
|---|---|---|
| `place_call` | `call_id`, `status`, `duration_s`, `server_time`, `started_at`, `answered_at`, `last_transcript_lines` (beim Start leer), `failure_reason`, `result_summary`, `context_received`, `deduplicated`, `plan_minutes_per_call_minute`, `max_call_minutes` (`src/mcp/mcp-tools.ts#uiTool("place_call")`) | Anruf-Datensatz |
| `get_call_status` | `call_id`, `status`, `failure_reason`, `duration_s`, `server_time`, `started_at`, `answered_at`, `last_transcript_lines` (`src/mcp/mcp-tools.ts#pickCallStatus`) | Anruf-Datensatz, Roh-Transkript |
| `await_call_event` (nur bei freigegebenem Rueckfrage-Kanal) | `event`, `event_id`, `questions`, `status`, `failure_reason`, `result_summary`, `result_pending`, `reached`, `counterparty_answer`, `next_steps`, `no_next_steps` (`src/mcp/mcp-tools.ts#awaitEventView`) | Rueckfragen, Anruf-Datensatz, Zusammenfassung und Ergebnis |
| `answer_consult` (nur bei freigegebenem Rueckfrage-Kanal) | `accepted`, `merged_facts` (`src/mcp/mcp-tools.ts#uiTool("answer_consult")`) | keine personenbezogenen Daten in der Antwort; die Eingabe ist unter Rueckfragen erfasst |
| `get_call_result` | `call_id`, `result_summary`, `result_pending`, `failure_reason`, `reached`, `counterparty_answer`, `next_steps`, `no_next_steps` (`src/mcp/mcp-tools.ts#pickTranscript`; Form in `docs/mcp-vertrag.json`) | Zusammenfassung und Ergebnis |
| `cancel_call` | `status`, bei einem Anruf ueber den Sprach-Agenten zusaetzlich technische Angaben zum Auflegen (`src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`) | Anruf-Datensatz (nur Status) |
| `get_agent_number` | `number` (`src/mcp/mcp-tools.ts#pickMyNumber`) | Rufnummer des Assistenten |
| `list_calls` | je Anruf `id`, `direction`, `counterparty`, `status`, `startedAt`, `result_summary`, `result_pending`, `reached`, `counterparty_answer`, `next_steps`, `no_next_steps` (`src/mcp/mcp-tools.ts#pickCall`) | Anruf-Datensatz (Nummer der Gegenseite; bei einem Anruf an die eigene hinterlegte Nummer ist es diese), Zusammenfassung und Ergebnis |
| `check_inbox` | je Eintrag `call_id`, `caller`, `at`, `result_summary`, `result_pending`, `reached`, `counterparty_answer`, `next_steps`, `no_next_steps`, `action_items`, `action_required`; dazu `remaining` (`src/posteingang/abruf-sql.ts#inboxEntryView`) | Eingangs-Eintraege, Zusammenfassung und Ergebnis, Aufgaben |
| `list_action_items` | Text je offener Aufgabe (`src/mcp/mcp-tools.ts#actionItemsText`) | Aufgaben |
| `get_agent_status` | `number`, `owner`, `calls`, `planUsagePercent`, `permissions` (`src/mcp/mcp-tools.ts#pickAgentStatus`) | Rufnummer des Assistenten, Mandant (Name des Auftraggebers), Nutzung und Kosten, Einstellungen |
| `send_feedback` | `received`, `reply_by_email` (`src/mcp/feedback.ts#registerSendFeedback`) | keine personenbezogenen Daten in der Antwort; die Eingabe ist unter Feedback erfasst |

`get_agent_status` nennt jetzt jedes Feld der Antwort beim Namen, einschliesslich des Namens
des Auftraggebers (Feld `owner`):
Werkzeugtext (get_agent_status): "the status of the phone agent with these fields: number"
`get_agent_number` liefert genau die Nummer, die die Beschreibung nennt:
Werkzeugtext (get_agent_number): "Returns the phone number of the phone agent."
Ob das Ziel des Anrufs erreicht ist, beurteilt Hermes nicht, das sagt auch die Beschreibung:
Werkzeugtext (get_call_result): "Hermes does not judge whether the objective of the call was achieved. The next_steps may stem from what the other party said on the phone and may already be done."
Einen vereinbarten Termin nennen `result_summary`, `counterparty_answer` und `next_steps`.
Das Anruf-Widget haengt an die Zusammenfassung hoechstens einen festen Satz an: warum der Sprachdienst
den Anruf beendet hat oder dass keine Person erreicht wurde (`src/ui/widgets/call/ergebnis.ts#resultLine`).

### Beruehrung besonderer Kategorien (Art. 9 DSGVO)

Anrufe bei Arztpraxen, Therapeuten oder Apotheken transportieren Gesundheitsbezug in
`objective`, `briefing`, Transkript und Zusammenfassung - zum Sprachmodell-, Sprach- und
Telefonie-Anbieter, bei eingeschalteter Vorab-Recherche zur Suche von Anthropic, beim
Nachschlag im Anruf als Suchanfrage an Exa (der Filter prueft keine Gesundheitsbegriffe), und
ueber die Werkzeug-Antworten an OpenAI/ChatGPT. Die Maskierung der Werkzeug-Antworten erfasst
Gesundheitsangaben nicht. Dasselbe gilt fuer die anderen besonderen Kategorien, wenn ein Anruf
sie beruehrt (etwa ein Anruf bei einer Gemeinde, einer Gewerkschaft oder einer Beratungsstelle).
Vor der Erhebung zeigt Hermes keinen Hinweis und holt keine Einwilligung ein: der Anruf startet
mit dem Aufruf von `place_call` (Teil A, "Eingeschraenkte und besonders schutzwuerdige Daten"). Dieses Dokument benennt das; die rechtliche Bewertung und eine etwaige
Einwilligungsformel sind Sache des Rechtstextes.

### Kontrollen, die der Code dem Nutzer gibt

- Laufenden Anruf abbrechen: `cancel_call` (`src/mcp/mcp-tools.ts#uiTool("cancel_call")`). Das beendet die
  Verbindung und setzt den Status `cancelled` (`src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`);
  das bis dahin entstandene Roh-Transkript wird beim Abschluss gelöscht, `get_call_status` liefert
  danach keine Zeilen mehr (Lücken 11 und 12 in Teil C, erledigt).
- Eingangs-Eintraege erneut lesen, ohne Markierungen zu aendern: `check_inbox` mit
  `include_seen` (`src/mcp/mcp-tools.ts#uiTool("check_inbox")`).
  Werkzeugtext (check_inbox): "With true, entries already marked as seen are returned again. Changes NO marker."
- Einstellungen im Self-Service (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings")`): frei setzbar sind nur Name,
  Sprache und Stil des Assistenten (`src/kundenkonto/self-service.ts#SELF_SERVICE_FREE_FIELDS`), dazu zwei Freigaben fuer
  persoenliche und Bankdaten, und diese nur restriktiver (`src/kundenkonto/self-service.ts#SELF_SERVICE_RESTRICT_ONLY_FIELDS`). Die eigene
  Nummer hat eigene Routen: Der Nutzer oeffnet ein Fenster zum Verbinden (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/connect")`), ruft Hermes an und
  bestaetigt die gesehene Nummer (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/confirm")`). Entfernen kann er sie jederzeit
  (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/remove")`).

### Kontrollen, die fehlen

- Zusammenfassungen abschalten: die Einstellung `allowSummaries` existiert (Default an,
  `src/db/migrate.ts#defaultSettings.allowSummaries`), der Nutzer kann sie aber nicht setzen. Die Self-Service-Route
  (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings")`) weist das Feld ab (`src/kundenkonto/self-service.ts#selfServicePatch`); die Route
  antwortet trotzdem mit den gespeicherten Einstellungen (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings")`) und
  nennt die Ablehnung nur im Audit-Log (`src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings")`). Umstellen kann es
  nur der Betreiber durch einen Eingriff im Datenbestand.
- Konto loeschen: keine Route. Im Self-Service gibt es keine DELETE-Route. Der Code sagt selbst, dass die
  Loeschung keinen Endpunkt hat (`src/anrufe/routen/api-read.ts#router.get("/api/tenant-data/export")`); es gibt dafuer nur ein
  Betreiber-Skript (`scripts/erase-tenant.js`).
- Datenexport: `GET /api/tenant-data/export` existiert, ist aber nur fuer den lokalen,
  vertrauenswuerdigen Aufrufer erreichbar, nicht fuer den Nutzer im Browser und nicht als
  Werkzeug (`src/anrufe/routen/api-read.ts#router.get("/api/tenant-data/export")`).

### Offen, nicht als erfuellt zu lesen

- Loeschen der Gespraeche beim Sprach-Anbieter von vor der Umstellung (#8558, Betreiber).
- Produktionswerte aller Fristen (Hosting-Dashboard, Betreiber).
- Inhalt von Datenschutzerklaerung und AGB (Rechtstext, Betreiber).

## Teil C: Luecken

Jede Luecke traegt ein benanntes Ziel, in einer von drei Formen: "Entscheidung des
Betreibers: ..." - die Luecke haengt an einer Entscheidung des Betreibers (etwa Rechtstext,
Fristen, Identitaetspruefung, Umfang der Schnittstelle), die genannt ist, aber noch nicht
gefallen ist. "bewusst nicht umgesetzt: ..." - die Luecke bleibt beim Code-Stand bestehen, der
Grund steht dabei. "geplante Aenderung: ..." - die technische Aenderung ist benannt, aber nicht
gebaut; bis sie gebaut ist, gilt die Luecke unveraendert. Kein Ziel-Wert behauptet eine
bestehende Durchsetzung.

1. **Keine serverseitige Zweckpruefung**: die Zweckbindung gegen Telemarketing, Werbe- und
   Verkaufsanrufe, Wahlkampf und Massenanwahl steht als Anweisung an das Modell woertlich in der
   den Server-Instructions
   (`src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE`), als Kurzfassung in `place_call` (`src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION`); der
   Server prueft den Zweck eines Anrufs nicht. Eine Bestaetigung je Anruf durch einen Menschen
   gibt es nicht mehr (#3265). Serverseitig gebremst wird ausserdem die Masse:
   Stundenlimit und Ziel-Grenze. Klauseln: "telemarketing", "spam", "political campaigning".
   Ziel: Entscheidung des Betreibers: ob eine serverseitige Zweckpruefung gebaut wird und ob
   der Nutzer vor dem Waehlen eine Erklaerung zum Zweck bestaetigt (Rechtstext); eine
   Stichwortpruefung ist bewusst nicht gebaut (Grund siehe "Telemarketing, Spam, Betrug").
2. **`context` bleibt ein zweites optionales Feld** neben dem `briefing`
   (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context`); die Beschreibung beschraenkt `context` auf das, was das Briefing
   nicht enthaelt, jedes Unterfeld nennt einen engen Zweck (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context`),
   das Schema erzwingt die Begrenzung aber nicht. Drei Unterfelder (Anlass, Beziehung zum
   Angerufenen, gewuenschtes Ergebnis) decken Inhalte, die auch die Beschreibung von
   `briefing` anfordert; eigenstaendig sind die Fakten, die der Agent korrekt nennen muss, und
   die offenen Fragen an den Auftraggeber. Klauseln: "broad contextual fields",
   "Collection minimization", "Data boundaries".
   Ziel: Entscheidung des Betreibers: Wegfall von `context` oder Begrenzung im Schema - beides
   aendert die Eingabeschnittstelle von `place_call`.
3. **Gesundheitsangaben und andere besondere Kategorien werden erhoben, nicht abgelehnt und
   nicht maskiert**: die Beschreibungen von `briefing` und `context` begrenzen sensible
   Angaben auf das Noetige (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.briefing`); ein Hinweis vor der
   Erhebung und eine Einwilligung fehlen; erkannt, abgelehnt oder maskiert werden diese Angaben nicht, und
   amtliche Kennnummern werden nur mit Beschriftung erkannt. Klauseln: "Restricted data",
   "Regulated Sensitive Data".
   Ziel: Entscheidung des Betreibers: ob und welche Einwilligungsformel der Nutzer vor dem
   Waehlen bestaetigt, ob der Hinweis rechtlich genuegt und ob Gesundheitsangaben fuer
   Arzttermine trotz der Restricted-Data-Liste zulaessig sind (Rechtstext).
4. Erledigt mit #8786: das wirkungslose Feld `on_out_of_scope` ist aus `place_call` entfernt.
5. **Keine Sperre fuer Mandate in sensiblen Bereichen** (Wohnen, Arbeit, Kredit, Versicherung,
   Recht, Medizin) (`src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.mandate.decide_freely`); es gibt nur
   einen Hinweis an das Modell, dort den Rahmen auf Terminzeiten zu beschraenken,
   im Feld `mandate.decide_freely` von `place_call` (`src/mcp/schemata.ts#mandateFields`) und in den
   Server-Anweisungen (`src/mcp/mcp-server-info.ts#WORKING_RULES`), den kein Code durchsetzt:
   Werkzeugtext (place_call): "In calls about contracts, loans, insurance, tenancy, employment or legal matters it is meant to cover appointment times only."
   Klausel: "automation of
   high-stakes decisions in sensitive areas without human review".
   Ziel: Entscheidung des Betreibers: ob eine serverseitige Sperre fuer Mandate in diesen
   Bereichen gebaut wird.
6. **Keine Loeschfrist** fuer Audit-Log (`src/db/migrations/0001_ausgang.sql#audit_log`), Nutzungs- und
   Kostendaten (`src/db/migrations/0001_ausgang.sql#usage_event`), Konten (`src/db/migrations/0001_ausgang.sql#account`). Klauseln: "data retention timelines",
   "Data practices".
   Ziel: Entscheidung des Betreibers: Loeschfristen je Datenart.
7. **Keine Loeschung und keine Auskunft im Self-Service** (`src/anrufe/routen/api-read.ts#router.get("/api/tenant-data/export")`). Klausel: "any controls offered to your users".
   Ziel: Entscheidung des Betreibers: ob Loeschung und Auskunft als Funktion im Self-Service
   angeboten werden oder weiter als Vorgang des Betreibers auf Anfrage.
8. **Datenabfluss an Such-Anbieter nicht in der Werkzeugdefinition**, zwei Mechanismen:
   (a) Vorab-Recherche: bei eingeschalteter Recherche gehen `briefing`, `objective` und
   `constraints` an die Suche von Anthropic (`src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS`,
   `src/anrufe/routen/api-calls.ts#router.post("/api/calls")`); (b) Nachschlag im Anruf: bei eingeschaltetem Nachschlag
   gehen vom Gespraechsmodell formulierte Suchanfragen aus dem Gespraech mit dem Angerufenen an
   Exa, gefiltert nur nach Ziffernfolgen, E-Mail, Zielnummer und woertlichem Zitat, ohne
   Namensfilter (`src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery`).
   Klausel: "If a tool sends data outside the current environment ..., this must be clear
   from the tool definition."
   Ziel: bewusst nicht umgesetzt: die Beschreibung von `place_call`
   hat einen festen Zeichen-Deckel, weil sie bei jedem Schritt des aufrufenden Modells
   mitgesendet werden; der verbleibende Platz (unter 40 Zeichen je Deckel) reicht fuer einen
   Satz zu Vorab-Recherche und Nachschlag nicht, und die Deckel werden dafuer nicht angehoben.
   Ob die Datenschutzerklaerung die Recherche, den Nachschlag und den Angerufenen als
   Betroffenen nennt, ist Teil von Luecke 13.
9. **Kein Beratungsverbot im Gespraechsprompt** fuer medizinische oder rechtliche Auskunft an
   das Gegenueber (`elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt`). Klausel: "tailored advice that requires a
   license".
   Ziel: bewusst nicht umgesetzt: die Luecke liegt im Gespraechsprompt des Sprach-Agenten;
   eine Aenderung dort veraendert das Verhalten in echten Anrufen und wird nur mit eigener
   Messung an Anrufen umgesetzt, nicht zusammen mit der Werkzeugschnittstelle.
10. **Auftraggeber-Name nicht identitaetsgeprueft**: der Name im Offenlegungssatz stammt aus
    dem Profil des Login-Anbieters (`src/kundenkonto/workos-anmeldung.ts#makeOidc.exchange.claims`) bzw. aus Freitext im
    Betreiber-Onboarding (`src/kundenkonto/routen/api-onboard.ts#operator.post("/api/onboard")`); die Pruefstufe fuer ausgehende
    Anrufe ist die Karte (`src/begriffe/mandant.ts#KYC_OUTBOUND_MIN`). Klauseln: "impersonation",
    "Identity theft, impersonation".
    Ziel: Entscheidung des Betreibers: ob der Auftraggeber-Name vor ausgehenden Anrufen
    identitaetsgeprueft wird.
11. Erledigt mit #8555: `get_call_status` gibt Rohzeilen nur noch während eines laufenden Anrufs zurück (`src/anrufdaten/anruf-ansicht.ts#publicCall`); danach liegt kein Transkript mehr vor.
12. Erledigt mit #8555: Das Roh-Transkript wird mit dem Speichern der Zusammenfassung gelöscht, ohne Zusammenfassung beim Abschluss, jeder Endstatus eingeschlossen; spätestens 24 Stunden nach Anrufende ist es weg (`src/anrufdaten/gespraechsverlauf-sql.ts#zusammenfassungSchreiben`).
13. **Rechtstext fehlt in diesem Dokument**: Datenschutzerklaerung und AGB, darin
    Mindestalter, Offenlegung der Metadaten, Information des Angerufenen als Betroffenem und
    die tatsaechlichen Fristen. Teil B liefert nur die Faktengrundlage. Klauseln: "Plugin
    submissions must include a clear, published privacy policy", "Children and teens deserve
    special protection.", "Data practices".
    Ziel: Entscheidung des Betreibers: Rechtstext (Datenschutzerklaerung und AGB), vom
    Betreiber geschrieben.

## Anker (maschinenlesbar)

<!-- ANKER-BEGIN
src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines | maskRestrictedText(
src/mcp/eingabe.ts#CALL_ARGS_EXEMPT_KEYS | export const CALL_ARGS_EXEMPT_KEYS = Object.freeze(["to", "confirmation_code", "language"]);
src/mcp/gateway.ts#placeCallHop | rejectRestrictedData(body, CALL_ARGS_EXEMPT_KEYS);
src/mcp/mcp-tools.ts#uiTool("answer_consult") | rejectRestrictedData({ answers }, []);
src/sperrdaten/restricted-data.ts#maskRestrictedText | export function maskRestrictedText(text)
src/sperrdaten/restricted-data.ts#luhnValid | function luhnValid(digits)
src/sperrdaten/restricted-data.ts#GOVERNMENT_ID_LABELS | const GOVERNMENT_ID_LABELS
src/sperrdaten/restricted-data.ts#TOKEN_PATTERNS | const TOKEN_PATTERNS
src/sperrdaten/restricted-data.ts#CREDENTIAL_LABELS | const CREDENTIAL_LABELS
src/sperrdaten/restricted-data.ts#RESTRICTED_CATEGORY | Gesundheitsdaten (PHI) werden NICHT erkannt
src/sperrdaten/restricted-data.ts#RESTRICTED_CATEGORY | IBAN/Bankkonto ist KEINE Kategorie der Richtlinie
src/anrufe/outbound-gates.ts#gate "outbound_frozen" | name: "outbound_frozen"
src/anrufe/outbound-gates.ts#gate "kyc" | name: "kyc"
src/anrufe/outbound-gates.ts#allowlistError | function allowlistError(
src/begriffe/mandant.ts#KYC_OUTBOUND_MIN | KYC_OUTBOUND_MIN = KYC_LEVEL.CARD
src/anrufe/outbound-gates.ts#numberGateError | nummernsperre(to)
src/anrufe/outbound-gates.ts#countryGateAllowed | function countryGateAllowed
src/anrufe/outbound-gates.ts#gate "number_gate" | name: "number_gate"
src/anrufe/outbound-gates.ts#callQuotaError | function callQuotaError
src/anrufe/outbound-gates.ts#tenantHourReached | maxCallsPerHour
src/anrufe/outbound-gates.ts#perTargetCapReached | function perTargetCapReached
src/anrufe/outbound-gates.ts#gate "budget" | name: "budget"
src/anrufe/outbound-gates.ts#gate "minutes" | name: "minutes"
src/anrufe/outbound-gates.ts#gate "owner_name" | name: "owner_name"
src/i18n/locales.ts#LOCALES.en.disclosure | this is an AI assistant calling on behalf of
src/i18n/eroeffnung.ts#drittEroeffnung | export function drittEroeffnung
elevenlabs/agent_configs/staging.json#conversation_config.agent.first_message (ebenso produktion.json) | "first_message": "{{eroeffnung}}"
src/elevenlabs/outbound.ts#dynamicVariables | eroeffnung
src/anrufe/callee-is-owner.ts#calleeIsOwner | to === ownNumber
src/kundendaten/handy-verbinden.ts#HANDY_BESTAETIGEN_SQL | SET private_number = handy_anrufer
src/elevenlabs/eroeffnung.ts#ownerFirstMessage | function ownerFirstMessage
src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS | RESEARCH_EGRESS_FIELDS = Object.freeze(["objective", "ownerNotes", "constraints"])
src/anrufe/routen/api-calls.ts#ergaenzeBriefing | ownerNotes: briefing
src/config.ts#rawConfig.researchEnabled | researchEnabled: boolEnv("RESEARCH_ENABLED", process.env.RESEARCH_ENABLED, { fallback: false })
elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt | NEVER search for names, phone numbers, addresses, health or financial details
src/anrufe/call-finish.ts#finishCall | if (call.status !== "completed" || !call.transcript.length) {
src/anrufe/call-finish.ts#finishCall | return;
src/anrufe/call-finish.ts#finishCall | if (uebergabeGescheitert(call)) {
src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel") | status: "cancelled"
src/elevenlabs/gespraech-beenden.ts#macheGespraechBeenden | beendeAnruf({ id: callId }, grund, { store, finishCall, terminateAndBillCall, billThunk })
src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines | last_transcript_lines: c.transcript
src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines | .slice(-LAST_TRANSCRIPT_LINES)
src/mcp/mcp-tools.ts#callStatusResult | pickCallStatus(call_id, c, loc.mcp)
src/mcp/mcp-tools.ts#pickCallStatus | bewusst offener Befund
src/kundenkonto/self-service.ts#SELF_SERVICE_FREE_FIELDS | SELF_SERVICE_FREE_FIELDS = ["agentName", "language", "agentStyle"]
src/kundenkonto/self-service.ts#SELF_SERVICE_RESTRICT_ONLY_FIELDS | SELF_SERVICE_RESTRICT_ONLY_FIELDS = ["allowPersonalData", "allowBankData"]
src/kundenkonto/self-service.ts#selfServicePatch | alles andere (allowSummaries
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings") | store.updateSettings(tenant, clean)
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings") | res.json(settings);
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings") | rejected=
src/mcp/mcp-tools.ts#LAST_TRANSCRIPT_LINES | const LAST_TRANSCRIPT_LINES = 6;
src/mcp/mcp-tools.ts#uiTool("get_call_result") | pickTranscript(call_id, c, loc.mcp)
elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt | Never say you have entered or booked something
elevenlabs/agent_configs/produktion.json#conversation_config.agent.prompt | you commit to nothing
src/db/migrations/0001_ausgang.sql#audit_log | CREATE TABLE IF NOT EXISTS audit_log
src/kundenkonto/audit-store.ts#makeAuditStore | Append-only Audit-Log-Schreiber
src/elevenlabs/precall-briefing.ts#briefingTool | const briefingTool
src/elevenlabs/precall-briefing.ts#sanitizedBriefing | mandate: mandate.value
src/kundenkonto/routen/_validation.ts#TEXT_LIMITS["mandate.decide_freely"] | "mandate.decide_freely": 1000
src/anrufe/outbound-weg.ts#outboundWegFuer | export function outboundWegFuer
src/anrufe/routen/api-calls.ts#router.post("/api/calls") | const wahl = outboundWegFuer(
src/elevenlabs/auftragstexte.ts#mandateText | function mandateText(mandate
src/anrufdaten/eingang.ts#pruneOldData | pruneOldData: verwaltung.aufbewahren,
src/zeitsteuerung.ts#RETENTION_SWEEP_INTERVAL_HOURS | const RETENTION_SWEEP_INTERVAL_HOURS = 6;
src/boot.ts#bootServer | runRetention(store, config)
src/db/migrations/0001_ausgang.sql#account | CREATE TABLE IF NOT EXISTS account
src/kundenkonto/konten-ablage.ts#makeAccounts.dropAccount | dropAccount: (sub) =>
src/db/migrations/0001_ausgang.sql#session | CREATE TABLE IF NOT EXISTS session
src/db/migrations/0001_ausgang.sql#tenant | CREATE TABLE IF NOT EXISTS tenant
src/db/migrations/0001_ausgang.sql#tenant | owner_name
src/db/migrations/0001_ausgang.sql#tenant | private_number
src/db/migrations/20261227155400_handy_verbinden.sql#tenant | handy_anrufer
src/db/migrations/0001_ausgang.sql#tenant | stripe_customer_id
src/db/migrations/0001_ausgang.sql#tenant | stripe_subscription_id
src/db/migrations/0001_ausgang.sql#settings | CREATE TABLE IF NOT EXISTS settings
src/db/migrations/0001_ausgang.sql#call | CREATE TABLE IF NOT EXISTS call
src/db/migrations/0001_ausgang.sql#call | to_e164
src/db/migrations/0001_ausgang.sql#call | goal
src/db/migrations/0001_ausgang.sql#call | briefing
src/db/migrations/0001_ausgang.sql#call | constraints
src/db/migrations/0001_ausgang.sql#call | context JSONB
src/db/migrations/0001_ausgang.sql#call | mandate JSONB
src/config.ts#rawConfig.retentionDays | retentionDays: numEnv("RETENTION_DAYS", process.env.RETENTION_DAYS, { fallback: 30, min: 0 })
src/anrufdaten/anrufe-loeschen-sql.ts#ABGELAUFEN.anrufe | anrufe: `status <> 'active' AND ended_at < $3 COLLATE "C"`,
src/db/migrations/0001_ausgang.sql#transcript_segment | CREATE TABLE IF NOT EXISTS transcript_segment
src/db/migrations/0001_ausgang.sql#call | result JSONB
src/config.ts#rawConfig.evidenceRetentionDays | fallback: 0
src/db/migrations/0001_ausgang.sql#action_item | CREATE TABLE IF NOT EXISTS action_item
src/anrufdaten/anrufe-loeschen-sql.ts#AUFBEWAHREN | DELETE FROM action_item WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.aufgaben}
src/db/migrations/0001_ausgang.sql#notification | CREATE TABLE IF NOT EXISTS notification
src/db/migrations/0001_ausgang.sql#call | inbox_entry_at
src/posteingang/abruf-sql.ts#OFFEN_BEDINGUNG | $2 OR inbox_seen_at IS NULL
src/db/migrations/0001_ausgang.sql#usage | CREATE TABLE IF NOT EXISTS usage
src/db/migrations/0001_ausgang.sql#usage_event | CREATE TABLE IF NOT EXISTS usage_event
src/db/migrations/0001_ausgang.sql#call_cost_evidence | CREATE TABLE IF NOT EXISTS call_cost_evidence
src/db/migrations/0001_ausgang.sql#calendar_event | CREATE TABLE IF NOT EXISTS calendar_event
src/config.ts#rawConfig.telnyxApiBase | https://api.telnyx.com
src/config.ts#ELEVENLABS_API_BASE | https://api.elevenlabs.io
src/konfiguration/rohwerte-llm.ts#rohwerteLlm.llmBaseUrl | llmBaseUrl: adresseEnv("LLM_BASE_URL"
src/config.ts#rawConfig.llmProvider | llmProvider: enumEnv("LLM_PROVIDER"
src/elevenlabs/llm/adapters/anthropic.ts#createAnthropicProvider | import Anthropic from "@anthropic-ai/sdk";
src/config.ts#rawConfig.exaApiBase | https://api.exa.ai
src/config.ts#rawConfig.stripeApiBase | https://api.stripe.com
src/config.ts#rawConfig.workosApiBase | https://api.workos.com
src/config.ts#rawConfig.brevoApiBase | https://api.brevo.com
src/betrieb/smtp-mail.ts#buildTransporter | import nodemailer from "nodemailer";
src/utils/render-api.ts | der Server spricht nie mit Render
src/mcp/mcp-tools.ts#uiTool("cancel_call") | "cancel_call"
src/mcp/mcp-tools.ts#uiTool("check_inbox") | "check_inbox"
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/settings") | router.post("/api/self-service/settings", webAuthMw
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/connect") | router.post("/api/self-service/private-number/connect", webAuthMw
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/confirm") | router.post("/api/self-service/private-number/confirm", webAuthMw
src/kundenkonto/routen/self-service-routes.ts#router.post("/api/self-service/private-number/remove") | router.post("/api/self-service/private-number/remove", webAuthMw
src/db/migrate.ts#defaultSettings.allowSummaries | allowSummaries: true
src/anrufe/routen/api-read.ts#router.get("/api/tenant-data/export") | Loeschung (Art. 17) hat KEINEN Endpunkt
src/anrufe/routen/api-read.ts#router.get("/api/tenant-data/export") | router.get("/api/tenant-data/export", internalOnly
src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.briefing | Only the context this call needs
src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context | Optional structured BACKGROUND, only for what the briefing lacks
src/mcp/mcp-tools.ts#PLACE_CALL_DESCRIPTION | CALL_PURPOSE_SHORT_RULE
src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE | export const CALL_PURPOSE_RULE
src/mcp/mcp-server-info.ts#CALL_PURPOSE_SHORT_RULE | export const CALL_PURPOSE_SHORT_RULE
src/mcp/mcp-server-info.ts#CALL_PURPOSE_EXCLUSIONS | export const CALL_PURPOSE_EXCLUSIONS
src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.context | open_questions: OPEN_QUESTIONS_FIELD
src/mcp/mcp-tools.ts#PLACE_CALL_REQUEST_SCHEMA.mandate.decide_freely | decide_freely: z
src/elevenlabs/research/sanitize.ts#RESEARCH_EGRESS_FIELDS | wir sehen die Query nicht, bevor sie rausgeht
src/elevenlabs/precall-briefing.ts#fetchPrecallBriefing | tenantAllows: mandant.settings.allowResearch
src/elevenlabs/research/registry.ts#PRECALL_PROVIDER | PRECALL_PROVIDER = RESEARCH_PROVIDER.ANTHROPIC_WEB_SEARCH
src/elevenlabs/research/in-call.ts#LOOK_UP_TOOL_NAME | export const LOOK_UP_TOOL_NAME = "look_up";
src/anrufe/routen/webhooks-elevenlabs.ts#preflightLookup | const sanitized = sanitizeLookupQuery(query, call);
src/elevenlabs/research/registry.ts#inCallSearchProvider | if (!config.research.exaApiKey) return null;
src/elevenlabs/research/registry.ts#elevenLabsLookupProviderFor | if (call.status !== ANRUF_AKTIV) return null;
src/elevenlabs/research/registry.ts#IN_CALL_PROVIDER | IN_CALL_PROVIDER = RESEARCH_PROVIDER.EXA_SEARCH
src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery | export function sanitizeLookupQuery(
src/elevenlabs/research/lookup-guard.ts#LOOKUP_DIGIT_RUN_MAX | LOOKUP_DIGIT_RUN_MAX = 4
src/elevenlabs/research/lookup-guard.ts#LOOKUP_QUERY_MAX_CHARS | LOOKUP_QUERY_MAX_CHARS = 120
src/elevenlabs/research/lookup-guard.ts#sanitizeLookupQuery | hat aber KEINEN Namensfilter
src/elevenlabs/gespraech-sichern.ts#schreibeNeueAnbieterZeilenOnce | store.addTranscript(callId, roleOf(zeile.role), zeile.message)
src/utils/text.js#containsVerbatimQuote | entry?.role === "caller"
src/kundenkonto/workos-anmeldung.ts#makeOidc.exchange.claims | firstName: user.first_name
src/kundenkonto/web-auth.ts#mintSession | await applyTenantIdentity(tenantId, { firstName, lastName })
src/kundenkonto/routen/api-onboard.ts#operator.post("/api/onboard") | Freitext
src/db/migrate.ts#betreiberEintragen | UPDATE tenant SET kyc_level = $2 WHERE id = $1 AND kyc_level IS NULL
src/mcp/mcp-tools.ts#pickAgentStatus | function pickAgentStatus(s, texts)
src/mcp/mcp-tools.ts#pickAgentStatus.number | number: s.agent.number ?? null
src/mcp/mcp-tools.ts#pickAgentStatus.owner | owner: s.agent.owner ?? null
src/mcp/mcp-tools.ts#pickAgentStatus.calls | calls: s.usage.calls
src/mcp/mcp-tools.ts#pickAgentStatus.planUsagePercent | planUsagePercent: s.usage.planUsagePercent ?? null
src/mcp/mcp-tools.ts#pickAgentStatus.permissions | permissions: permissionsSummary(s.settings, texts.permissionLabels)
src/mcp/mcp-tools.ts#pickMyNumber | function pickMyNumber(s)
src/mcp/mcp-tools.ts#pickMyNumber.number | return { number: s.agent.number ?? null };
src/mcp/mcp-tools.ts#pickCall | function pickCall(c, formatDate)
src/mcp/mcp-tools.ts#pickCall | counterparty: (c.direction === "outbound" ? c.to : c.from) ?? null
src/mcp/mcp-tools.ts#pickCallStatus | function pickCallStatus(callId, c, texts)
src/mcp/mcp-tools.ts#pickTranscript | export function pickTranscript(callId, c, texts = null)
src/mcp/mcp-tools.ts#awaitEventView | function awaitEventView({ callId, event, finished, texts })
src/mcp/mcp-tools.ts#awaitEventView.questions | questions: Array.isArray(event.questions) ? event.questions.map(maskRestrictedText) : []
src/mcp/mcp-tools.ts#uiTool("place_call") | const data = {
src/mcp/mcp-tools.ts#uiTool("answer_consult") | /consult/answer
src/mcp/mcp-tools.ts#uiTool("answer_consult") | structuredContent: { accepted: true, merged_facts: mergedFacts }
src/mcp/mcp-tools.ts#actionItemsText | ${maskRestrictedText(item.text)}
src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/consult/answer") | const { event_id: eventId, answers, status } = req.body
src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel") | status: "cancelled"
src/anrufe/routen/api-read.ts#router.get("/api/state") | number: activeNumberFor(s, tenantId)
src/posteingang/abruf-sql.ts#inboxEntryView | function inboxEntryView(
src/anrufdaten/anrufe-loeschen-sql.ts#abgelaufenesAufraeumen | export async function abgelaufenesAufraeumen(
src/db/migrations/0001_ausgang.sql#tenant | first_name TEXT
src/db/migrations/0001_ausgang.sql#call | consults JSONB
src/db/migrations/0001_ausgang.sql#number | CREATE TABLE IF NOT EXISTS number (
src/db/migrations/0001_ausgang.sql#number | provider
src/elevenlabs/outbound.ts#dynamicVariables.owner_name | owner_name: owner,
src/elevenlabs/eroeffnung.ts#vornameOhnePlatzhalter | const vorname = alsText(firstName);
src/anrufe/call-finish.ts#finishCall | store.tenantContext(call.tenantId).settings.agentName
ANKER-END -->

## Werkzeug-Zitate (maschinenlesbar)

Jede Zeile ist ein woertlicher Teilstring der Beschreibung oder einer Eingabe-Beschreibung des
genannten Werkzeugs im echten `tools/list` (HTTP `/mcp` und, wo registriert, stdio).

<!-- WERKZEUGZITAT-BEGIN
place_call | Which destinations are allowed is decided by the server through its safety gates
get_call_status | duration and the last transcript lines
get_call_result | This tool NEVER returns the raw transcript
place_call | A summary, not a raw copy.
place_call | Only so the agent can state why it calls: 1-3 sentences, not a copy of the chat.
place_call | Only the context this call needs: what it is about, the names involved, relevant preferences and history, the desired outcome and tone.
place_call | Optional structured BACKGROUND, only for what the briefing lacks; every subfield is optional.
place_call | Sensitive details only as needed.
place_call | Not for telemarketing, unsolicited advertising or political campaign calls.
place_call | NO secrets, passwords or payment data.
place_call | NO secrets/passwords/payment data.
place_call | Starts a real phone call by the AI agent to a phone number, pursuing the given objective, and is NOT reversible once placed; billed per minute to the caller's account.
place_call | it is read out VERBATIM to the called party right after the disclosure
place_call | Contains only what the user has said.
place_call | Outside this frame the agent commits to nothing and takes a message; WITHOUT this field that applies to every proposal.
place_call | In calls about contracts, loans, insurance, tenancy, employment or legal matters it is meant to cover appointment times only.
place_call | Through this the agent books NOTHING and gets NO calendar access - it only commits verbally to what the user allowed in advance.
place_call | Set it to false ONLY when the user explicitly does not want that transcript kept.
check_inbox | With true, entries already marked as seen are returned again. Changes NO marker.
get_agent_status | the status of the phone agent with these fields: number
get_agent_number | Returns the phone number of the phone agent.
WERKZEUGZITAT-END -->

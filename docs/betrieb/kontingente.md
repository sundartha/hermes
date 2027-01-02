# Kontingente: gleichzeitige Anrufe bei Telnyx, ElevenLabs und Anthropic

Prüfliste: Kennungen K1 (Telnyx), K2 (ElevenLabs) und K3 (Anthropic) in `docs/betrieb/launch-pruefliste.md`. Die Schwelle je Kennung steht als `PFLICHT` in `scripts/launch-pruefliste.mjs`. Wert ist die Zahl gleichzeitiger Anrufe, die das Konto beim Anbieter nachweislich trägt.

Neben der Zusage des Anbieters vergibt Hermes selbst nur eine begrenzte Zahl von Leitungsplätzen (`src/anrufe/leitungsplaetze.ts`): eine Kapazität je Anbieter, davon hält eine Reserve einen Teil von ausgehenden Anrufen frei (ElevenLabs: Einstellungen `ELEVENLABS_PLAETZE` und `ELEVENLABS_PLAETZE_RESERVE`, Standards in `src/konfiguration/rohwerte-store.ts`; Telnyx: `TELNYX_PLAETZE` und `TELNYX_PLAETZE_RESERVE`, beide zusammen setzen; die Reserve muss bei beiden Anbietern unter den Plätzen liegen, sonst startet Hermes nicht), und `BEDARF` sagt, welcher Weg Plätze bei welchen Anbietern belegt. Für Anthropic gibt es dort keinen Platz.

## Symptom

- Anrufe warten auf eine Leitung (Status `queued`) oder werden abgewiesen (Prüfspur `ausgelastet`, Quelle: `src/anrufe/outbound-gates.ts`).
- Ein Anbieter lehnt Anrufstarts wegen Auslastung ab (Quelle: `startRejectionReason` und `CHANNEL_LIMIT_MARK` in `src/begriffe/failure-reason.ts`).
- Die Prüfspur `gleichzeitig_limit` ist etwas anderes: Dort greift die Grenze je Kunde (`AUSGEHEND_JE_KUNDE`), kein Anbieterkontingent.
- Ebenso der Grund `gleichzeitig_eingehend` in der Kennzahl `hermes.call.denied`: Dort greift die Grenze eingehender Anrufe je Kunde (`EINGEHEND_JE_KUNDE`).
- Auch der Grund `technische_stoerung` in `hermes.call.denied` ist kein Kontingent, siehe „Technische Störung bei eingehenden Anrufen“.

## Prüfen

1. Belegung gegen Kapazität je Anbieter ansehen: Kennzahlen `hermes.lines.occupied` und `hermes.lines.capacity`, dazu `hermes.queue.length` (Namen in `src/utils/betriebsmessung.ts`).
2. Telnyx (K1): im Telnyx-Konto das Limit gleichzeitiger Kanäle ablesen oder schriftlich bestätigen lassen. Anrufe über ElevenLabs belegen auch Telnyx, siehe `BEDARF`.
3. ElevenLabs (K2): im Konto den Tarif und dessen Grenze gleichzeitiger Gespräche ablesen.
4. Anthropic (K3): in der Anthropic-Konsole die Limits für Anfragen und Token je Zeitfenster ablesen. Die Umrechnung auf gleichzeitige Anrufe braucht den gemessenen Verbrauch je Anruf; ohne Messung bleibt K3 leer.

## Beheben

1. Reicht ein Kontingent nicht, beantragt Antonio beim Anbieter die Erhöhung oder wechselt den Tarif. Der Antrag zählt erst, wenn die Zusage vorliegt.
2. Ein höheres Kontingent nutzt Hermes nur, wenn die Kapazität dazu passt. Liegt sie unter der Schwelle aus `PFLICHT` oder über der Zusage des Anbieters, wird sie angepasst: für ElevenLabs über `ELEVENLABS_PLAETZE`, passend zur Zusage gesetzt. Der Wert der Produktion steht in `render.yaml` (Dienst `Hermes`) und wird dort geändert, nicht nur im Render-Dashboard. `ELEVENLABS_PLAETZE_RESERVE` steht dort nicht, für sie gilt der Standard im Code. Für Telnyx über `TELNYX_PLAETZE` und `TELNYX_PLAETZE_RESERVE` im Render-Dashboard, beide Werte zusammen.
3. Bis dahin die Last senken, etwa angekündigte Anrufwellen verschieben. Sicherheits- und Kosten-Gates werden dafür nicht gelockert.

## Eintragen

Je Anbieter trägt Antonio Wert, Datum und Beleg (Zusage, Tarifseite mit Kontostand, Ticket des Anbieters) selbst in die Prüfliste ein. Ein beantragtes oder geschätztes Kontingent wird nicht eingetragen.

## Eskalieren

Werden Anrufe wegen Auslastung abgewiesen und lässt sich die Last nicht senken, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.

## Gleichzeitige Anrufe je Kunde

Damit ein Kunde nicht alle Plätze belegt, laufen bei ihm höchstens zwei ausgehende (`AUSGEHEND_JE_KUNDE`) und höchstens zwei eingehende Anrufe (`EINGEHEND_JE_KUNDE`) gleichzeitig, beide Zahlen stehen in `src/anrufe/leitungsplaetze.ts`. Die Richtungen zählen getrennt, und die Grenzen gelten auch für den Betreiber-Mandanten.

- Der dritte eingehende Anrufer hört „This line is currently unavailable. Please try again later. Goodbye.“, dann legt Hermes auf. Beim Kunden entsteht kein Anruf. Im Log steht `[inbound] gleichzeitig_eingehend to=…`, in `hermes.call.denied` der Grund `gleichzeitig_eingehend`.
- Kann Hermes die Belegung nicht rechtzeitig lesen, nimmt es den eingehenden Anruf an, ohne ihn zu zählen. Im Log steht `[leitungsplaetze] Eingehend nicht gezaehlt:`.

## Technische Störung bei eingehenden Anrufen

Antwortet die Datenbank beim Speichern und Prüfen der Meldung gegen doppelte Zustellung, bei der Suche nach der angerufenen Nummer, beim Merken des Bestätigungsanrufs, beim Lesen der Restminuten oder beim Anlegen des Anrufs langsam, wartet Hermes bis 13,5 Sekunden nach Eintreffen des Anrufs und bearbeitet ihn dann normal weiter (`nachschlagenBisMs` in `src/begriffe/turn-budget.ts`). Dauert es länger oder scheitert die Annahme an einem Fehler, hört der Anrufer die Ansage für ein technisches Problem, dann legt Hermes auf. Im Log steht `[inbound] technische_stoerung to=…`, in `hermes.call.denied` der Grund `technische_stoerung`. Beim Kunden entsteht dann kein Anruf. Nur wenn die Datenbank das Speichern erst nach Ablauf der Frist bestätigt, steht der Anruf als gescheitert (`failed`) in der Liste; er belegt keinen Leitungsplatz und zählt nicht in der Nutzung.

Die 13,5 Sekunden setzen voraus, dass Telnyx mindestens 15 Sekunden auf die Antwort wartet. In der TeXML-Application bei Telnyx muss „Hang-up on timeout“ (`first_command_timeout`) deshalb aus sein oder mindestens 15 Sekunden betragen. Steht dort weniger, legt Telnyx auf, bevor der Anrufer etwas hört; dann wird `PROVIDER_WEBHOOK_HARDCUT_MS` angepasst.

## Minuten je Tarif

Die Minuten, die ein Kunde je Abrechnungsperiode telefonieren darf, gelten für eingehende und ausgehende Anrufe zusammen. Sind sie aufgebraucht, hört ein Anrufer dieselbe Ansage, der Grund in `hermes.call.denied` ist dann `minutes`. Die Zahl der Minuten kommt aus den Einstellungen `MINUTEN_STARTER` (Tarif Starter), `MINUTEN_PLUS` (Tarif Plus) und `MINUTEN_PRO` (Tarif Pro). Die Werte stehen in `render.yaml`; die Pflichtliste in `src/konfiguration/pflicht-einstellungen.json` nennt, wo sie gesetzt sein müssen. Gerechnet wird in `src/billing/restminuten.ts`, gelesen in `src/konfiguration/minuten-je-tarif.ts`.

- Jede Einstellung ist eine Zahl oder eine Liste (`25,30`) in der Reihenfolge der Preise in `STRIPE_STARTER_PRICE_ID`, `STRIPE_PLUS_PRICE_ID` und `STRIPE_BUSINESS_PRICE_ID`: Der erste Wert gehört zum verkauften Preis, der zweite zum zweiten. Der letzte gilt für alle weiteren Preise und für Abos, deren Preis Hermes nicht kennt. So behält jedes Abo die Minuten seines Preises. Wie die Liste geändert wird, steht in `docs/RUNBOOK-STRIPE-LIVE.md`, Abschnitt 14.
- Fehlt ein Wert lokal oder im Test, hat der Kunde keine Minuten und ist gesperrt. In Produktion und Staging bricht der Start ab.
- Ein Wert, der keine ganze Zahl ab 0 ist, auch ein leerer Eintrag in der Liste, bricht den Start in jeder Umgebung ab.
- Der Betreiber-Mandant ist von der Minutenprüfung ausgenommen.

# Runbook: Outbound

## `outage_not_placed` (Bestand, E3b)

Der VERKEHRSBASIERTE Ausfall-Melder (E3b): erkennt einen systematischen Ausfall an
gescheiterten Anrufen selbst. S. `PLAN-OUTBOUND-RESILIENZ.md` E3b. Die Meldung geht als Vorfall
(`alert`, Schluessel = Fehlerklasse) an den Alarm-Eingang (Better Stack oder Slack, `BETTERSTACK_ALERT_URL`, s.
`.env.example`); nur eine mit 2xx angenommene Meldung gilt als zugestellt, sonst wiederholt sie
sich nach `OUTAGE_ALERT_RETRY_MS`. Ein produktiver Start ohne diesen Eingang wird verweigert
(`src/konfiguration/alarm-eingang-pruefung.ts`); vor dem Deploy im Render-Dashboard setzen.

## `platform_number_hold` (Bestand, C8/E3b)

Eine Kuendigung haengt wegen einer Plattform-Bindung (`platform_number_in_use`) laenger
als 24h. Eigener, dauerhaft entprellter Meldeweg (`kuendigungen=N nummern=M` in der
Alarmzeile). S. `PLAN-OUTBOUND-RESILIENZ.md` Abschnitt 9. Gemeldet wird wie beim Ausfall als
Vorfall an den Better-Stack-Eingang, mit Wiederholung nach `OUTAGE_ALERT_RETRY_MS`, solange der
Eingang die Meldung nicht angenommen hat.

## Absender

Absender = eigene Nummer des Mandanten, sonst Abbruch.

## Ausgang bei ElevenLabs

Damit ElevenLabs über eine Nummer selbst wählen kann, braucht sie dort die Zugangsdaten unserer
Telnyx-Verbindung (`outbound_trunk_config`, Quelle: `ausgangsTrunkKoerper` in
`src/nummern/ausgangs-trunk.ts`). Hermes schickt sie beim Anlegen einer Nummer mit. Bestehenden aktiven
Nummern ohne passenden Ausgang trägt der Abgleich beim Serverstart sie nach, sofern `PROVISIONING_ENABLED`
an ist; der eingehende Teil bleibt dabei unverändert. Die Zugangsdaten kommen aus
`TELNYX_SIP_TRUNK_USERNAME` und `TELNYX_SIP_TRUNK_PASSWORD`, die nur im Render-Dashboard stehen.

Fehlt einer der beiden Werte, startet der Server trotzdem, legt Nummern ohne Ausgang an und nennt die
fehlende Variable: `[boot] Konfig-Warnung: <NAME> ist leer - Nummern bleiben bei ElevenLabs ohne Ausgang.`
Vorhandene Ausgänge bleiben unverändert. Sind beide Werte eingetragen, rüstet der nächste Start nach.

**Wie vielen Nummern fehlt er?** Die Zeile `[el-trunk] sweep fertig …` nennt `ohne_ausgang=<Zahl>`: aktive
Nummern, die nach dem Abgleich keinen passenden Ausgang haben, auch solche ohne Registrierung. Scheitert das
Schreiben, steht dort `[el-trunk] schreiben_fehlgeschlagen nummer_id=… status=…`; der nächste Start versucht es
erneut.

**Zugangsdaten wechseln:** Ein geändertes Passwort bei gleichem Benutzer erkennt der Abgleich nicht, weil
ElevenLabs das Passwort nicht zeigt. Ein geänderter Benutzer wird erkannt, wenn ElevenLabs ihn zeigt.

**Nach dem ersten Nachrüsten auf Staging** an einer Nummer `GET /v1/convai/phone-numbers/<id>` vorher und
nachher vergleichen (kein Anruf, keine Kosten): `inbound_trunk` muss gleich sein, auch `wait_for_ack`, und am
`outbound_trunk` müssen `username`, `transport` und `enabled_codecs` so stehen, wie Hermes sie schickt.

## Anrufweg umstellen

`OUTBOUND_WEG` legt je Umgebung fest, wer neue ausgehende Anrufe wählt: `telnyx_vorspann` (Hermes wählt über Telnyx,
die bisherige Methode) oder `elevenlabs` (ElevenLabs wählt, Telnyx meldet den Verlauf an Hermes). Einen Rückfall auf den
anderen Weg gibt es nicht. Anrufe, die beim Umstellen laufen, enden auf ihrem alten Weg normal.

**Stand:** Vorgesehen ist `elevenlabs` in beiden Dateien, `render-staging.yaml` und `render.yaml`. Staging fährt so seit
dem 29.12.2026. In der Produktion gilt der Wert erst, wenn ihr Blueprint freigegeben und ausgeliefert ist. Welchen Weg
ein Anruf wirklich nimmt, zeigt im Protokoll die Zeile `[el-outbound-weg] weg=…`.

**Ein Merge stellt nichts um, die nächste Freigabe schon.** Auto Sync ist für beide Blueprints aus
(`docs/RUNBOOK-LAB-LIVE.md`, „Blueprint einmal verbinden“), und die Abläufe „staging“ und „Lasttest“ fassen `OUTBOUND_WEG`
nicht an. Jede Freigabe (`render blueprints approve`) setzt dagegen den Wert aus der Datei durch, auch wenn sie wegen
eines anderen Werts geschieht, etwa `ELEVENLABS_PLAETZE`. Deshalb `render.yaml` erst nach den Schritten 1 bis 3
freigeben, `render-staging.yaml` erst nach den Schritten 1 bis 4. Fehlt die Kennung aus Schritt 2, startet danach kein
ausgehender Anruf.

### Reihenfolge, auf Staging und in der Produktion

Staging und Produktion brauchen je eine eigene Telnyx-SIP-Verbindung. Auf Staging darf dabei kein Lasttest laufen.
Vorher müssen die „Voraussetzungen“ am Ende dieses Abschnitts erfüllt sein.

**Neue Werte bei Render gelten erst mit einem Deploy.** Deshalb beim Speichern „Save and deploy“ wählen: Das liefert den
vorhandenen Build mit den neuen Werten aus, es kommt kein neuer Code live. „Restart service“ übernimmt neue Werte nicht
(https://render.com/docs/deploys).

1. **Telnyx, an der SIP-Verbindung:** als Webhook-Adresse `<PUBLIC_URL>/voice/vorspann` eintragen (Staging:
   `https://hermes-staging-erpv.onrender.com/voice/vorspann`) und „Enable Call Cost“ einschalten.
2. **Render, am Hermes-Dienst:** `TELNYX_SIP_TRUNK_CONNECTION_ID` mit der Kennung dieser Verbindung eintragen. Prüfen,
   dass auch `TELNYX_SIP_TRUNK_USERNAME` und `TELNYX_SIP_TRUNK_PASSWORD` stehen.
3. **Mit „Save and deploy“ ausliefern** und warten, bis kein Server ohne die Kennung mehr läuft. Im Protokoll muss
   `[el-trunk] sweep fertig` den Wert `ohne_ausgang=0` nennen, denn Nummern ohne Ausgang können auf dem neuen Weg nicht anrufen.
4. **Nur Staging, für den Lasttest:** bei `hermes-ersatz` dieselbe `TELNYX_SIP_TRUNK_CONNECTION_ID` eintragen und
   mit „Save and deploy“ ausliefern.
5. **Erst jetzt** umstellen. In der Produktion steht der Wert schon in `render.yaml`: den Blueprint freigeben und
   ausliefern, nach `docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der Produktion aendern“, ab Schritt 2. Auf Staging am
   Hermes-Dienst `OUTBOUND_WEG=elevenlabs` setzen und mit „Save and deploy“ ausliefern.

**Warum erst die Kennung:** Beim Ausrollen laufen alter und neuer Server nebeneinander. Kennt der alte die Kennung
nicht, beantwortet er die Meldungen von Telnyx mit 200 und tut nichts, sie sind dann verloren. Kennt der neue sie nicht,
startet kein ausgehender Anruf.

**Lasttest auf der bisherigen Methode:** Das Budget von `route_place_call` gilt für den neuen Weg. Ist Staging auf
`telnyx_vorspann` zurückgestellt, kann es rot werden, ohne dass etwas kaputt ist.

### Rückweg

Er ist auf Staging und in der Produktion gleich:

1. Am Hermes-Dienst bei Render `OUTBOUND_WEG=telnyx_vorspann` setzen und mit „Save and deploy“ ausliefern, nicht mit
   „Restart service“. Sobald der Deploy fertig ist, wählt Hermes neue Anrufe wieder über Telnyx. Kontrolle: Beim nächsten
   ausgehenden Anruf steht im Protokoll `[el-outbound-weg] weg=telnyx_vorspann`.
2. Gleich danach die Datei der Umgebung per Pull Request nachziehen, `render-staging.yaml` oder `render.yaml`. Sonst stellt
   die nächste Freigabe wieder auf `elevenlabs`. In denselben Pull Request gehört die Erwartung in
   `test/start/staging-blueprint-getrennt.test.js`, bei der Produktion auch die in
   `test/gemeinsam/prod-config-smoke.test.js`.

`TELNYX_SIP_TRUNK_CONNECTION_ID` und die Einstellungen bei Telnyx bleiben stehen, sonst gehen die Meldungen noch laufender
Anrufe verloren.

**Ein Rollback bei Render kann den Weg mit umstellen**, auch über den Workflow `notfall`: Er nimmt die Umgebungswerte des
Ziel-Deploys. Liegt dieser vor der Umstellung, wählt danach wieder Hermes über Telnyx. Liegt er auch vor dem Eintragen der
Kennung, fehlt sie, und die Meldungen noch laufender Anrufe gehen verloren. Deshalb nach jedem Rollback `OUTBOUND_WEG` und
`TELNYX_SIP_TRUNK_CONNECTION_ID` prüfen.

### Ältere Stände in der Produktion

Der Prompt des Agenten braucht die Variable `begruessung_hinweis`. Hermes schickt sie ab `2539ee5a8`. Fehlt sie, bricht
ElevenLabs das Gespräch vor dem ersten Wort ab, eingehend und ausgehend und auf beiden Anrufwegen.

- **Ausrollen:** Der Agent wird vor dem Start des neuen Servers übertragen (`preDeployCommand`), der alte Server
  arbeitet also kurz mit dem neuen Prompt. Deshalb muss die Produktion schon auf einem Stand ab `2539ee5a8` laufen. Das
  ist seit dem 29.12.2026 so. Im Zweifel nennt `/healthz` den Commit.
- **Zurückrollen:** Nicht auf einen Stand vor `2539ee5a8` gehen, solange bei ElevenLabs der neue Prompt steht. Ob Render
  beim Zurückrollen auch den Agenten zurücksetzt, ist nicht geprüft.

### Erster echter Anruf auf Staging

Er kostet Geld und braucht vorher Antonios Ja. Danach prüfen:

- Im Protokoll steht bei „Leitung gemeldet“ eine `callId` und `folge: "verarbeiten"`. Sonst passen `from`, `to` oder
  `occurred_at` der Meldung nicht zum Auftrag, und Hermes legt den eigenen Anruf auf.
- Die Dauer bei ElevenLabs (`start_time_unix_secs`, `accepted_time_unix_secs`, `call_duration_secs`) passt zu
  `call.answered` und `call.hangup` von Telnyx. Zählt sie schon ab dem Wählen, muss Hermes das Ende ab
  `start_time_unix_secs` rechnen, wenn es ElevenLabs danach fragt.

Danach auf Staging beobachten:

- Antwortet ElevenLabs mit `success: false` und trotzdem mit einer `conversation_id`?
- Wie oft bekommt eine Kostenmeldung 503, weil die Leitung zu keinem Anruf gehört? Ihr Betrag wird nicht gespeichert.

### Offene Punkte auf dem neuen Weg

Was der Kunde liest:

- **Kein Transkript während des Gesprächs:** `get_call_status` zeigt auf dem neuen Weg erst nach dem Ende etwas, obwohl
  die Beschreibung die letzten Zeilen verspricht (`src/mcp/beschreibungen.ts`).
- **Unklarer Start:** Antwortet ElevenLabs mit 408, 5xx oder gar nicht, liest der Kunde „could not be started“. Genauer
  wäre der vorhandene Text `CALL_START_UNCONFIRMED`, denn der Anruf läuft vielleicht schon.
- **Abbruch vor der Wahl:** Der Kunde liest „The request was rejected. Please check the input and try again.“, obwohl
  seine Eingabe stimmt. Soll `src/mcp/gateway.ts` den Grund weitergeben?
- **Minuten beim Start aufgebraucht:** Der Text nennt einen Fehler auf unserer Seite, und mehrere solche Anrufe können
  einen falschen Ausfallalarm auslösen. Empfohlen ist der vorhandene Grund `budget-exhausted`.

Was mit Anrufen passieren kann:

- **Schon beim Wählen abgelehnt:** Dem Agenten der Produktion ist noch kein Webhook für gescheiterte Anrufstarts
  zugeordnet. Bis dahin endet ein solcher Anruf dort erst nach 268 Sekunden (`docs/betrieb/elevenlabs-meldungen.md`,
  #10199).
- **Vertauschte Anrufe:** Wählt ElevenLabs einen beendeten Anruf verspätet, während ein neuer mit denselben Nummern
  beauftragt ist, bekommt der neue die falsche Leitung, und das richtige Gespräch wird aufgelegt. Trägt eine Meldung von
  Telnyx eine Kennung, die zur `sip_call_id` aus der Antwort von ElevenLabs passt?
- **Nicht lesbare Minuten** gelten als aufgebraucht und können ein Gespräch beenden. Das gilt auf beiden Wegen.
- **Nur das Abheben geht verloren:** Hermes legt nach rund 4,5 Minuten auf und nennt `no-answer`, obwohl gesprochen wird.
- **Das Auflegen geht verloren:** Der Anruf bleibt bis zu seiner Grenze `active` und belegt den Leitungsplatz.
- **Fristenrunde:** Antwortet ElevenLabs nicht, wartet sie bis zu 10 s je Fristart, und Fristen anderer Anrufe
  verschieben sich so lange. Soll die Frage außerhalb der Runde laufen oder eine kürzere Frist haben?

Voraussetzungen:

- Der neue Prompt der Produktion (`elevenlabs/agent_configs/produktion.json` mit `begruessung_hinweis`) ist ausgerollt.
  Sonst hört der Agent auf dem neuen Weg, die Begrüßung sei schon gesagt.
- Wird `PRECALL_BRIEFING_TIMEOUT_MS` erhöht, muss `placeCallHopFristMs` (`src/anrufe/anruf-fristen.ts`) die Fristen des
  neuen Wegs mitzählen (8 s für die Frage nach dem Ausgang, 20 s für den Auftrag).

## Reparaturlauf (Bestands-DIDs, Backfill)

`npm run elevenlabs:nummern` (Quelle: `scripts/el-nummern-registrierung.mjs`) prueft (Default), ob jede aktive Tenant-DID eine eigene
ElevenLabs-Registrierung traegt, deren `phone_number` mit ihr uebereinstimmt, und listet
Waisen (Registrierungen ohne passende aktive DID). NUR-LESEND im Default-Modus.

```
npm run elevenlabs:nummern                                   # --pruefen (Default), nur-lesend
npm run elevenlabs:nummern -- --anlegen --ja-wirklich         # legt fehlende Registrierungen an
npm run elevenlabs:nummern -- --anlegen --ja-wirklich --nur=<numberId>  # Pilot: EINE Nummer
```

Ohne die beiden SIP-Variablen legt `--anlegen` Nummern ohne Ausgang an. Der nächste Serverstart mit
Zugangsdaten rüstet sie nach.

Fail-closed: fehlender `ELEVENLABS_API_KEY` (bzw. bei `--anlegen` fehlende `ELEVENLABS_AGENT_ID`,
Quelle `fehlendeZugangsdaten` in `src/nummern/nummern-registrierung.ts`) ⇒ Exit 1 mit benannter Meldung, nie ein
stilles OK. Betriebliche Voraussetzung: `DATABASE_URL` + IP in der
Prod-DB-Allowlist (Lehre `prod-db-ip-allowlist`: „SSL connection closed unexpectedly" heisst
Firewall, nicht TLS).

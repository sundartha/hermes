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

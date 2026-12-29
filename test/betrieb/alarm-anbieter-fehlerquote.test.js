import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
import { werteAlarmAus } from "./alarm-auswertung.js";
import { sendetVon } from "./hermes-reihen.js";

const { zaehler } = sendetVon(DIENSTE.produktion);
const jeMinute = (anzahl, aufruf) => zaehler("hermes_anbieter_aufrufe_total", aufruf, anzahl);

const LAGEN = [
  [
    "alle 10 Telnyx-Aufrufe je Minute scheitern, während Hermes 120-mal je Minute erfolgreich laufende Gespräche abfragt",
    "meldet",
    [jeMinute(10, { anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis: "fehler" }), jeMinute(120, { anbieter: "elevenlabs", vorgang: "gespraech-abfragen", ergebnis: "ok" })],
  ],
  [
    "ElevenLabs lehnt alle 5 Anrufaufträge je Minute ab, während Hermes 120-mal je Minute erfolgreich laufende Gespräche abfragt",
    "meldet",
    [jeMinute(5, { anbieter: "elevenlabs", vorgang: "anruf-beauftragen", ergebnis: "fehler" }), jeMinute(120, { anbieter: "elevenlabs", vorgang: "gespraech-abfragen", ergebnis: "ok" })],
  ],
  [
    "nachts scheitern nur das Abfragen und Beenden eines Gesprächs, das ElevenLabs nicht mehr kennt",
    "meldet nicht",
    [jeMinute(1, { anbieter: "elevenlabs", vorgang: "gespraech-abfragen", ergebnis: "fehler" }), jeMinute(1, { anbieter: "elevenlabs", vorgang: "gespraech-beenden", ergebnis: "fehler" })],
  ],
  [
    "5 von 100 Telnyx-Aufrufen je Minute scheitern",
    "meldet nicht",
    [jeMinute(5, { anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis: "fehler" }), jeMinute(95, { anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis: "ok" })],
  ],
];

for (const [lage, erwartet, reihen] of LAGEN) {
  test(`Der Alarm zur Anbieter-Fehlerquote ${erwartet}: ${lage}`, async () => {
    const { ergebnis, gemessen } = await werteAlarmAus("anbieter-fehlerquote", reihen.flat());
    assert.equal(ergebnis, erwartet, `Anteil gescheiterter Aufrufe ${gemessen}`);
  });
}

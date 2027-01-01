import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
import { werteAlarmAus } from "./alarm-auswertung.js";
import { MINUTEN_SEIT_START, sendetVon } from "./hermes-reihen.js";

const produktion = sendetVon(DIENSTE.produktion);
const staging = sendetVon(DIENSTE.test);

const verzoegerung = (umgebung, ms) => umgebung.stand("hermes_eventloop_delay_p99_milliseconds", {}, ms);
const begonnen = (umgebung, anzahl) => umgebung.zaehler("hermes_call_started_total", { direction: "outbound" }, anzahl / MINUTEN_SEIT_START);
const beendet = (umgebung, anzahl, ausgang) =>
  umgebung.zaehler("hermes_call_ended_total", { direction: "outbound", ...ausgang }, anzahl / MINUTEN_SEIT_START);
const telnyxAufrufeJeMinute = (umgebung, anzahl, ergebnis) =>
  umgebung.zaehler("hermes_anbieter_aufrufe_total", { anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis }, anzahl);

for (const [uid, lage, erwartet, reihen] of [
  ["heartbeat-fehlt", "die Produktion steht, Staging sendet weiter", "meldet", [verzoegerung(staging, 20)]],
  ["heartbeat-fehlt", "keine Umgebung sendet", "meldet", []],
  ["heartbeat-fehlt", "nur die Produktion sendet", "meldet nicht", [verzoegerung(produktion, 20)]],
  ["heartbeat-fehlt", "Produktion und Staging senden", "meldet nicht", [verzoegerung(produktion, 20), verzoegerung(staging, 20)]],
  ["eventloop-p99", "Staging hängt 900 ms, die Produktion 20 ms", "meldet nicht", [verzoegerung(staging, 900), verzoegerung(produktion, 20)]],
  ["eventloop-p99", "die Produktion hängt 900 ms, Staging 20 ms", "meldet", [verzoegerung(produktion, 900), verzoegerung(staging, 20)]],
  [
    "anruf-erfolgsquote",
    "auf Staging scheitern 40 von 40 Anrufen, in der Produktion 0 von 40",
    "meldet nicht",
    [begonnen(staging, 40), beendet(staging, 40, { ergebnis: "failed", grund: "not-placed" }), begonnen(produktion, 40), beendet(produktion, 40, { ergebnis: "completed", grund: "keiner" })],
  ],
  [
    "anbieter-fehlerquote",
    "in der Produktion scheitern 10 von 10 Aufrufen je Minute, auf Staging gelingen 1000 je Minute",
    "meldet",
    [telnyxAufrufeJeMinute(produktion, 10, "fehler"), telnyxAufrufeJeMinute(staging, 1000, "ok")],
  ],
]) {
  test(`Der Alarm ${uid} ${erwartet}: ${lage}`, async () => {
    const { ergebnis, gemessen } = await werteAlarmAus(uid, reihen.flat());
    assert.equal(ergebnis, erwartet, `gemessen ${gemessen}`);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE = 17.6;
const KARENZ_SEKUNDEN = 5;

const gedeckteZeichen = (datei, karenzSekunden) =>
  Math.floor((agentKonfig(datei).turn.initial_wait_time - karenzSekunden) * LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE);

for (const datei of AGENT_DATEIEN) {
  test(`6161-A2 ${datei}: initial_wait_time von 15 s deckt die Wiedergabe bis 264 Zeichen ohne Karenz und bis 176 Zeichen mit 5 s Karenz`, () => {
    assert.equal(gedeckteZeichen(datei, 0), 264, "15 s decken 264 Zeichen ohne Karenz");
    assert.equal(gedeckteZeichen(datei, KARENZ_SEKUNDEN), 176, "15 s decken 176 Zeichen mit 5 s Karenz");
  });
}

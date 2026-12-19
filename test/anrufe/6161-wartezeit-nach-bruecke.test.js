import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { wertAnPfad } from "../../scripts/lib/elevenlabs-besitz.mjs";

const vorlage = JSON.parse(readFileSync(new URL("../../elevenlabs/agent_configs/outbound-agent.template.json", import.meta.url), "utf8"));

const ERÖFFNUNG_ZEICHEN = 183;
const LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE = 17.6;
const KARENZ_SEKUNDEN = 5;
const WARTEZEIT_PFAD = "agent.conversation_config.turn.initial_wait_time";

const bruecke = (zeichen) => zeichen / LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE + KARENZ_SEKUNDEN;

test("6161-A1 Rechnung: 183 Zeichen mit 17,6 Zeichen/s plus 5 s Karenz sind 15,4 Sekunden", () => {
  assert.equal(bruecke(ERÖFFNUNG_ZEICHEN).toFixed(1), "15.4");
});

const gedeckteZeichen = (karenzSekunden) =>
  Math.floor((wertAnPfad(vorlage, WARTEZEIT_PFAD).wert - karenzSekunden) * LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE);

test("6161-A2 Vorlage: initial_wait_time von 15 s deckt die Wiedergabe bis 264 Zeichen ohne Karenz und bis 176 Zeichen mit 5 s Karenz", () => {
  assert.equal(gedeckteZeichen(0), 264, "15 s decken 264 Zeichen ohne Karenz");
  assert.equal(gedeckteZeichen(KARENZ_SEKUNDEN), 176, "15 s decken 176 Zeichen mit 5 s Karenz");
});

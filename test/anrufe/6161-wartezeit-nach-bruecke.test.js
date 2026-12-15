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

test("6161-A2 Vorlage: initial_wait_time deckt die Wiedergabe bis 528 Zeichen ohne Karenz und bis 440 Zeichen mit 5 s Karenz", () => {
  assert.equal(gedeckteZeichen(0), 528);
  assert.equal(gedeckteZeichen(KARENZ_SEKUNDEN), 440);
});

test("6161-A3 Vorlage: initial_wait_time endet erst, nachdem eine 183-Zeichen-Eröffnung nach 10,4 Sekunden samt 5 s Karenz ausgespielt ist", () => {
  const wiedergabeSekunden = ERÖFFNUNG_ZEICHEN / LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE;
  assert.equal(wiedergabeSekunden.toFixed(1), "10.4");
  assert.ok(wertAnPfad(vorlage, WARTEZEIT_PFAD).wert >= bruecke(ERÖFFNUNG_ZEICHEN), "183 Zeichen mit 5 s Karenz sind nicht gedeckt");
});

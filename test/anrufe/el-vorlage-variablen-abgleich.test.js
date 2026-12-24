import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";

import { consultAllowedForCall } from "../../src/consult/gate.ts";

import { pinConfig, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { AGENT_DATEIEN, ZUORDNUNG_PFAD, agentKonfig, templatePlaceholderNames } from "../helpers/el-vorlage-variablen.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const zuordnung = () => JSON.parse(readFileSync(ZUORDNUNG_PFAD, "utf8")).agents;
const agentIdVon = (datei) => zuordnung().find((agent) => agent.config === `agent_configs/${datei}`).id;

function konfigFuer(datei) {
  const konfig = pinConfig();
  konfig.voice.elevenLabsOutbound = { ...konfig.voice.elevenLabsOutbound, agentId: agentIdVon(datei) };
  return konfig;
}

for (const datei of AGENT_DATEIEN) {
  test(`EL-VORLAGE-VARIABLEN: der Anrufstart fuer den Agenten aus ${datei} schickt jeden Platzhalter mit, den die Datei benutzt, und weiter call_limit_s`, async () => {
    const benutzt = templatePlaceholderNames([datei]);
    const gesendet = await sendeAnrufstart({ makeElevenLabsOutbound, consultAllowedForCall, config: konfigFuer(datei) });
    assert.ok(benutzt.has("eroeffnung_gesagt"), `Vorbedingung: ${datei} benutzt eroeffnung_gesagt`);

    const fehlend = [...benutzt].filter((name) => !Object.hasOwn(gesendet, name));
    assert.deepEqual(
      fehlend,
      [],
      `${datei} benutzt ${fehlend.join(", ")} - der Anrufstart schickt das NICHT mit. ` +
        "Das ist der Close-1008-Fall (tasks/spike2-messung.jsonl:12): der Platzhalter " +
        "bleibt unaufgeloest, der Anbieter bricht das Gespraech vor dem ersten Wort ab.",
    );
    assert.ok(
      Object.hasOwn(gesendet, "call_limit_s"),
      "der Anrufstart schickt call_limit_s weiter mit, solange der Live-Agent den alten Prompt mit diesem Platzhalter hat",
    );
  });
}

const AUFTRAG_PLATZHALTER = [
  "objective",
  "constraints",
  "background",
  "mandate",
  "callee_relation",
  "inbound_situation",
  "eroeffnung_gesagt",
  "consult_available",
  "lookup_available",
];

for (const datei of AGENT_DATEIEN) {
  test(`EL-VORLAGE-VARIABLEN: der Prompt in ${datei} setzt jeden Auftrags-Platzhalter ein`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    const fehlend = AUFTRAG_PLATZHALTER.filter((name) => !prompt.includes(`{{${name}}}`));
    assert.deepEqual(
      fehlend,
      [],
      `${datei}: dem Prompt fehlen ${fehlend.join(", ")}. Der Agent bekommt diesen Teil des Auftrags oder des ` +
        "Rueckfrage-/Nachschlage-Tors beim Anrufstart nie zu sehen.",
    );
  });
}

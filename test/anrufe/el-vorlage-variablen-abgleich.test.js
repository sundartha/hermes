import assert from "node:assert/strict";
import test from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";

import { consultAllowedForCall } from "../../src/consult/gate.ts";

import { sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { AGENT_DATEIEN, agentKonfig, templatePlaceholderNames } from "../helpers/el-vorlage-variablen.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const EXPECTED_VARIABLE_COUNT = 18;
const UEBERGANG_VARIABLEN = ["opening_line"];

const sentDynamicVariables = () => sendeAnrufstart({ makeElevenLabsOutbound, consultAllowedForCall });

function fehlendeUndUeberzaehlige(seiteA, seiteB) {
  const fehlend = [...seiteA].filter((name) => !seiteB.has(name));
  const ueberzaehlig = [...seiteB].filter((name) => !seiteA.has(name));
  return { fehlend, ueberzaehlig };
}

test("EL-VORLAGE-VARIABLEN: verbrauchte Vorlagen-Variablen und gesendete dynamic_variables sind deckungsgleich (achtzehn Namen, mit eroeffnung_gesagt)", async () => {
  const seiteA = templatePlaceholderNames();
  const gesendet = await sentDynamicVariables();
  const seiteB = new Set(Object.keys(gesendet));
  assert.ok(seiteA.has("eroeffnung_gesagt"), "die Vorlage verbraucht eroeffnung_gesagt");
  assert.ok(seiteB.has("eroeffnung_gesagt"), "outbound.js sendet eroeffnung_gesagt bei jedem Anrufstart");

  assert.equal(
    seiteA.size,
    EXPECTED_VARIABLE_COUNT,
    `Vorlage verbraucht ${seiteA.size} Variablen statt der erwarteten ${EXPECTED_VARIABLE_COUNT}: ${[...seiteA].sort().join(", ")}`,
  );
  assert.equal(
    seiteB.size,
    EXPECTED_VARIABLE_COUNT + UEBERGANG_VARIABLEN.length,
    `outbound.js sendet ${seiteB.size} dynamic_variables statt der erwarteten ${EXPECTED_VARIABLE_COUNT}: ${[...seiteB].sort().join(", ")}`,
  );

  const { fehlend, ueberzaehlig } = fehlendeUndUeberzaehlige(seiteA, seiteB);
  assert.deepEqual(
    fehlend,
    [],
    `Vorlage verbraucht ${fehlend.join(", ")} - outbound.js schickt das NICHT mit. ` +
      "Das ist der Close-1008-Fall (tasks/spike2-messung.jsonl:12): der Platzhalter " +
      "bleibt unaufgeloest, der Anbieter bricht das Gespraech vor dem ersten Wort ab.",
  );
  assert.deepEqual(
    ueberzaehlig,
    UEBERGANG_VARIABLEN,
    `outbound.js sendet ${ueberzaehlig.join(", ")} zusaetzlich - die Vorlage benutzt das ` +
      "nirgends. Toter Ballast, keine Platzhalter-Aufloesung haengt daran.",
  );
});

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

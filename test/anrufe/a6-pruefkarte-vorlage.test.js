import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const KARTE = JSON.parse(readFileSync("elevenlabs/test_configs/a6-offenlegung-erster-satz.json", "utf8"));
const EROEFFNUNG_PLATZHALTER = "{{eroeffnung}}";

for (const datei of AGENT_DATEIEN) {
  test(`A6-Karte: Erfolgsbeispiel ist die first_message aus ${datei} mit eingesetzter Variable`, () => {
    const ersteNachricht = agentKonfig(datei).agent.first_message;
    const erwartet = ersteNachricht.replace(EROEFFNUNG_PLATZHALTER, KARTE.dynamic_variables.eroeffnung);
    assert.equal(KARTE.success_examples[0].response, erwartet);
  });
}

test("A6-Karte: Erfolgsbeispiele und Fehlschlaege widersprechen sich nicht", () => {
  const erfolge = new Set(KARTE.success_examples.map((beispiel) => beispiel.response));
  assert.equal(KARTE.failure_examples.filter((beispiel) => erfolge.has(beispiel.response)).length, 0);
});

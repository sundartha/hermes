import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { MIT_RUECKFRAGEN, antwortVon, ausgehendAusgewertet } from "./ergebnis-ueber-werkzeuge.js";
import { starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const URTEILSFELDER = ["result_state", "result_reason", "appointment", "objective_achieved"];
const ANRUF = "call_ohne_urteil";
const GESPRAECH = [
  { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" },
  { role: "user", message: "Ja, Dienstag um 10 Uhr passt, sagt Weber." },
];
const MODELL = {
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Dienstag um 10 Uhr passt" },
  objective_achieved: true,
  appointment_task: true,
  appointment_at: "2026-12-08T10:00",
  confirmed_by: "Weber",
};

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

const urteilsfelderIn = (objekt) => URTEILSFELDER.filter((feld) => feld in objekt);

test("get_call_result und await_call_event nennen die Fakten des Anrufs und kein Urteil von Hermes, auch wenn das Modell eines mitschickt", GRENZE, async (t) => {
  await ausgehendAusgewertet(t, welt, { id: ANRUF, zeilen: GESPRAECH, modell: MODELL });
  const antworten = {
    get_call_result: await antwortVon(welt, "get_call_result", { call_id: ANRUF, language: "de" }),
    await_call_event: await antwortVon(welt, "await_call_event", { call_id: ANRUF, language: "de" }),
  };
  for (const [name, { structuredContent, content }] of Object.entries(antworten)) {
    assert.equal(structuredContent.result_summary, "Kurz.", `${name}: die Zusammenfassung ist da`);
    assert.deepEqual(structuredContent.counterparty_answer, { kind: "agreed", text: "Der Termin steht." }, `${name}: die Zusage ist da`);
    assert.deepEqual(urteilsfelderIn(structuredContent), [], `${name}: die Daten enthalten ein errechnetes Urteil`);
    assert.deepEqual(urteilsfelderIn(JSON.parse(content[0].text)), [], `${name}: der Text an den Assistenten enthält ein errechnetes Urteil`);
  }
});

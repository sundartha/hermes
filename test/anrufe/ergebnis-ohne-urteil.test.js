import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult } from "../helpers.js";
import { MIT_RUECKFRAGEN, antwortVon, ausgehendAusgewertet } from "./ergebnis-ueber-werkzeuge.js";
import { starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const URTEILSFELDER = ["result_state", "result_reason", "appointment", "objective_achieved"];
const ERGEBNISWERKZEUGE = ["get_call_result", "await_call_event"];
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

async function werkzeugliste() {
  const { tools } = await readToolResult(await mcpPost(`${welt.srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/list" }));
  return new Map(tools.map((werkzeug) => [werkzeug.name, werkzeug]));
}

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

test("die Werkzeugliste kündigt kein Urteil an, weder im Ausgabeschema noch in der Beschreibung", GRENZE, async () => {
  const werkzeuge = await werkzeugliste();
  for (const name of [...ERGEBNISWERKZEUGE, "place_call"]) {
    assert.deepEqual(urteilsfelderIn(werkzeuge.get(name).outputSchema.properties), [], `${name}: das Ausgabeschema kündigt ein Urteil an`);
  }
  for (const name of ERGEBNISWERKZEUGE) {
    const { description } = werkzeuge.get(name);
    assert.deepEqual(URTEILSFELDER.filter((feld) => description.includes(feld)), [], `${name}: die Beschreibung nennt ein Urteil`);
  }
});

test("ein Termin wird nicht als eigene Angabe neben Zusammenfassung, Antwort und nächsten Schritten gespeichert", GRENZE, async (t) => {
  const id = "call_ohne_terminfeld";
  await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: MODELL });
  const antwort = await abrufMitFrist(`${welt.srv.localUrl}/api/tenant-data/export`);
  assert.equal(antwort.status, HTTP_OK);
  const { result } = (await antwort.json()).calls.find((anruf) => anruf.id === id);
  assert.equal(result.reached, "person", "Vorbedingung: der Export enthält das Ergebnis");
  assert.doesNotMatch(JSON.stringify(result), /appointment|confirmedBy/);
});

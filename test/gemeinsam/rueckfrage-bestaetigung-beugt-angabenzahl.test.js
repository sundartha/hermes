import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { captureToolHandlers } from "./werkzeug-registrierung.js";

const CALL_ID = "call_angabenzahl";
const EVENT_ID = "c0";
const HTTP_OK = 200;

async function mitGateway(mergedFacts, pruefung) {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ accepted: true, merged_facts: mergedFacts }));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await pruefung();
  } finally {
    process.env.GATEWAY_URL = vorher;
    await new Promise((fertig) => server.close(fertig));
  }
}

async function antwortAufRueckfrage({ sprache, mergedFacts, status, answers }) {
  return mitGateway(mergedFacts, async () => {
    const handler = captureToolHandlers({ consultAllowed: true, language: sprache }).get("answer_consult");
    return handler({ call_id: CALL_ID, event_id: EVENT_ID, status, answers });
  });
}

async function pruefeBestaetigung({ sprache, mergedFacts, answers, text }) {
  const ergebnis = await antwortAufRueckfrage({ sprache, mergedFacts, status: "final", answers });
  assert.equal(ergebnis.content[0].text, text);
}

test("answer_consult final: S5: französische Sitzung, 0 Angaben in der englischen Mehrzahl", () =>
  pruefeBestaetigung({ sprache: "fr", mergedFacts: 0, answers: ["Bello"], text: "0 details passed on to the call." }));

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;
const CALL_ID = "call_7930_h1";
const GESPEICHERTE_ZUSAMMENFASSUNG = "Termin am Montag bestätigt";
const DONE_CONSULT = { event: "done", eventId: null, questions: [] };

const ANRUF_OHNE_FELD_SUMMARY = {
  id: CALL_ID,
  status: "completed",
  direction: "outbound",
  language: "de",
  startedAt: "2026-12-14T10:00:00.000Z",
  endedAt: "2026-12-14T10:02:00.000Z",
  transcript: [],
};

function captureTools(ctx) {
  const handlers = new Map();
  registerTools({ registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} }, mitTexterzeugung(ctx));
  return handlers;
}

async function ergebnisUeberGateway(anruf) {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.includes("/consult") ? DONE_CONSULT : anruf));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    const werkzeuge = captureTools({ scopedTenant: "tenant_7930", consultAllowed: true, language: "de" });
    return await werkzeuge.get("get_call_result")({ call_id: CALL_ID, language: "de" });
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

const FAELLE = [
  {
    name: "ein ausgewerteter Anruf ohne das Feld summary liefert result_summary null statt eines fehlenden Felds",
    zusatz: { objectiveAchieved: false, result: null },
    wartetAufErgebnis: false,
  },
  {
    name: "ein noch nicht ausgewerteter Anruf haelt die schon gespeicherte Zusammenfassung zurueck",
    zusatz: { auswertung: "offen", objectiveAchieved: null, result: null, summary: GESPEICHERTE_ZUSAMMENFASSUNG },
    wartetAufErgebnis: true,
  },
  {
    name: "ein ausgewerteter Anruf mit leerer Zusammenfassung liefert result_summary null statt eines leeren Texts",
    zusatz: { objectiveAchieved: true, result: { reached: "person", counterpartyAnswer: null, nextSteps: [] }, summary: "" },
    wartetAufErgebnis: false,
  },
];

for (const { name, zusatz, wartetAufErgebnis } of FAELLE) {
  test(name, async () => {
    const ergebnis = await ergebnisUeberGateway({ ...ANRUF_OHNE_FELD_SUMMARY, ...zusatz });
    assert.ok(!ergebnis.isError, "get_call_result meldet keinen Werkzeugfehler");

    const textAnDasModell = ergebnis.content.map((teil) => teil.text).join("\n");
    for (const [ort, daten] of [["structuredContent", ergebnis.structuredContent], ["Text an das Modell", JSON.parse(textAnDasModell)]]) {
      assert.ok(Object.hasOwn(daten, "result_summary"), `${ort}: das Feld result_summary ist vorhanden`);
      assert.equal(daten.result_summary, null, `${ort}: result_summary ist null`);
      assert.equal(daten.result_pending, wartetAufErgebnis, `${ort}: result_pending ist ${wartetAufErgebnis}`);
    }
    assert.ok(!textAnDasModell.includes(GESPEICHERTE_ZUSAMMENFASSUNG), "die gespeicherte Zusammenfassung steht nicht im Text an das Modell");
  });
}

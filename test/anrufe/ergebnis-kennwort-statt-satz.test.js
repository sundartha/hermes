import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;
const CALL_ID = "call_7882_h1";
const FRUEHERER_WARTETEXT_EN = "(No summary available yet - wait about 5 seconds and call again if needed.)";
const WARTETEXTE = /No summary available yet|Noch keine Zusammenfassung|Pas encore de résumé/;
const FEHLSCHLAGSAETZE = /did not go through|nicht zustande gekommen/;
const DONE_CONSULT = { event: "done", eventId: null, questions: [] };

function captureTools(ctx) {
  const handlers = new Map();
  registerTools({ registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} }, mitTexterzeugung(ctx));
  return handlers;
}

async function mitGateway(anruf, lauf) {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.includes("/consult") ? DONE_CONSULT : anruf));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await lauf(captureTools({ scopedTenant: "tenant_7882", consultAllowed: true, language: "de" }));
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

const textAnDasModell = (ergebnis) => ergebnis.content.map((teil) => teil.text).join("\n");

const abgeschlossen = (zusatz) => ({
  id: CALL_ID,
  status: "completed",
  direction: "outbound",
  startedAt: "2026-12-14T10:00:00.000Z",
  endedAt: "2026-12-14T10:02:00.000Z",
  transcript: [],
  summary: null,
  ...zusatz,
});

test("Kriterium 1: ein abgeschlossener Anruf mit ausstehender Auswertung liefert result_pending und keinen Wartetext", async () => {
  for (const language of ["de", "en", "fr"]) {
    const ergebnis = await mitGateway(abgeschlossen({ language, auswertung: "offen", objectiveAchieved: null, result: null }), (werkzeuge) =>
      werkzeuge.get("get_call_result")({ call_id: CALL_ID, language: "de" }),
    );
    assert.equal(ergebnis.structuredContent.result_pending, true, `${language}: ohne ausgewertetes Ergebnis meldet get_call_result result_pending`);
    assert.equal(ergebnis.structuredContent.result_summary, null, `${language}: ohne ausgewertetes Ergebnis ist result_summary leer`);
    const text = textAnDasModell(ergebnis);
    assert.match(text, /"result_pending":true/, `${language}: der Text an das Modell nennt result_pending`);
    assert.doesNotMatch(text, WARTETEXTE, `${language}: kein Wartetext im Text an das Modell`);
  }
});

test("Kriterium 2: ein ausgewertetes unklares Ergebnis liefert seine Zusammenfassung woertlich und result_pending false", async () => {
  const ergebnis = await mitGateway(
    abgeschlossen({ language: "de", summary: FRUEHERER_WARTETEXT_EN, objectiveAchieved: "unclear", result: { outcome: "Offen" } }),
    (werkzeuge) => werkzeuge.get("get_call_result")({ call_id: CALL_ID, language: "de" }),
  );
  assert.equal(ergebnis.structuredContent.result_pending, false, "mit ausgewertetem Ergebnis wartet die Karte nicht");
  assert.equal(ergebnis.structuredContent.objective_achieved, "unclear");
  assert.equal(ergebnis.structuredContent.result_summary, FRUEHERER_WARTETEXT_EN);
});

const gescheitert = abgeschlossen({ status: "failed", language: "es", failureReason: "no-answer", objectiveAchieved: null, result: null });

test("Kriterium 3: ein gescheiterter Anruf in es liefert bei Abfrage in de nur das Kennwort no-answer, keinen Fehlschlagsatz", async () => {
  const ergebnis = await mitGateway(gescheitert, (werkzeuge) => werkzeuge.get("get_call_result")({ call_id: CALL_ID, language: "de" }));
  assert.equal(ergebnis.structuredContent.result_summary, null, "ein gescheiterter Anruf traegt keinen Fehlschlagsatz in result_summary");
  assert.equal(ergebnis.structuredContent.failure_reason, "no-answer", "get_call_result liefert das Kennwort des Fehlschlags");
  assert.equal(ergebnis.structuredContent.result_pending, false, "ein gescheiterter Anruf wartet auf kein Ergebnis");
  const text = textAnDasModell(ergebnis);
  assert.match(text, /"failure_reason":"no-answer"/, "der Text an das Modell nennt das Kennwort des Fehlschlags");
  assert.doesNotMatch(text, FEHLSCHLAGSAETZE, "kein Fehlschlagsatz im Text an das Modell");
});

test("Kriterium 3: await_call_event liefert beim Ende des gescheiterten Anrufs keinen Satz und result_pending false", async () => {
  const ereignis = await mitGateway(gescheitert, (werkzeuge) => werkzeuge.get("await_call_event")({ call_id: CALL_ID, after_event_id: undefined }));
  assert.equal(ereignis.structuredContent.result_summary, null, "das Ende eines gescheiterten Anrufs traegt keinen Fehlschlagsatz");
  assert.equal(ereignis.structuredContent.result_pending, false, "das Ende eines gescheiterten Anrufs wartet auf kein Ergebnis");
  assert.equal(ereignis.structuredContent.failure_reason, "no-answer");
});

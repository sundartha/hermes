import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { echtWarten } from "../echt-warten.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const WARTEZEIT_MS = 5000;
const TAKT_MS = 50;
const ZEILE_SQL = "SELECT summary, objective_achieved, result FROM call WHERE id = $1";
const RUHE_NACH_MODELL_MS = 1500;
const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";
const MODELL_ANTWORT = {
  summary: "Termin vereinbart.",
  actionItems: [],
  objective_achieved: true,
  outcome: "Termin am Dienstag um 14 Uhr vereinbart.",
  commitments: ["Termin bestaetigt"],
  counterparty_commitments: [],
  open_points: [],
  next_step: null,
  facts: [],
  evidence: [],
};

let modellAntwort = MODELL_ANTWORT;
let modellAufrufe = 0;
const stub = http.createServer((req, res) => {
  modellAufrufe += 1;
  req.resume();
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "msg_zsa_mock",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: JSON.stringify(modellAntwort) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 20, output_tokens: 30 },
      }),
    );
  });
});
await new Promise((bereit) => stub.listen(0, "127.0.0.1", bereit));
after(() => stub.close());

async function beendeAnruf() {
  const seed = seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    numbers: [
      {
        id: "num_zsa",
        e164: DOMESTIC_TEST_NUMBER.e164,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    calls: [
      seedCall({
        id: "zsa_2520",
        direction: "outbound",
        provider: "telnyx",
        costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
        from: DOMESTIC_TEST_NUMBER.e164,
        status: "completed",
        answeredAt: ANSWERED_AT,
        endedAt: ENDED_AT,
        transcript: [
          { role: "agent", text: "Koennen wir einen Beratungstermin vereinbaren?", at: ANSWERED_AT },
          { role: "caller", text: "Ja, Dienstag 14 Uhr passt.", at: ANSWERED_AT },
        ],
      }),
    ],
  });
  const srv = await starteHermesAufPglite({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}` }, seed });
  try {
    const vorher = modellAufrufe;
    const res = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=zsa_2520`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(res.status, HTTP_OK);
    const frist = performance.now() + WARTEZEIT_MS;
    while (modellAufrufe === vorher) {
      assert.ok(performance.now() < frist, "Modell nicht gefragt");
      await echtWarten(TAKT_MS);
    }
    await echtWarten(RUHE_NACH_MODELL_MS);
    let { rows } = await srv.sql(ZEILE_SQL, ["zsa_2520"]);
    while (!rows[0].result) {
      assert.ok(performance.now() < frist + WARTEZEIT_MS, "Ergebnis nicht gespeichert");
      await echtWarten(TAKT_MS);
      ({ rows } = await srv.sql(ZEILE_SQL, ["zsa_2520"]));
    }
    return {
      summary: rows[0].summary,
      objectiveAchieved: rows[0].objective_achieved,
      result: rows[0].result,
    };
  } finally {
    await srv.stop();
  }
}

test("ZSA-1: nach dem Anrufende stehen Zusammenfassung, Ziel und Ergebnis in der gespeicherten Datei", async () => {
  const anruf = await beendeAnruf();
  assert.equal(anruf.summary, "Termin vereinbart.");
  assert.equal(anruf.objectiveAchieved, "true");
  assert.equal(anruf.result.outcome, "Termin am Dienstag um 14 Uhr vereinbart.");
  assert.deepEqual(anruf.result.commitments, ["Termin bestaetigt"]);
});

test("ZSA-2: eine unbekannte Anrufkennung aendert nichts", async () => {
  const { store } = await makePgTestStore();
  assert.equal(store.recordCallAssessment("call_gibt_es_nicht", { objectiveAchieved: true, result: null }), null);
});

test("ZSA-3: nennt das Modell kein Ziel, steht unclear im Speicher", async () => {
  modellAntwort = { ...MODELL_ANTWORT, objective_achieved: undefined };
  try {
    assert.equal((await beendeAnruf()).objectiveAchieved, "unclear");
  } finally {
    modellAntwort = MODELL_ANTWORT;
  }
});

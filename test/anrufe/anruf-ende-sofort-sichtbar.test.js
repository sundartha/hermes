import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { kundeAttrappe } from "../helpers.js";

const OWNER_TENANT = "owner";
const CALL_ID = "call_ende_sofort";

function anruf(felder) {
  return {
    id: CALL_ID,
    tenantId: OWNER_TENANT,
    status: "completed",
    answeredAt: "2026-11-22T18:48:00.000Z",
    transcript: [{ role: "agent", text: "Guten Tag" }],
    ...felder,
  };
}

async function starteInstanz(gespeichert) {
  const tenant = {
    requestTenant: () => OWNER_TENANT,
    requireTenant: () => OWNER_TENANT,
    tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
  };
  const store = mitAboGelesen({
    anrufFuerAnsicht: async (id) => (id === CALL_ID ? gespeichert : null),
    tenantContext: () => ({ settings: { allowSummaries: true } }),
    kundeOderRueckfall: async () => kundeAttrappe({ settings: { allowSummaries: true } }),
  });
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  return new Promise((listening) => {
    const http = app.listen(0, () => listening(http));
  });
}

async function werkzeuge(server) {
  const handlers = new Map();
  registerTools(
    { registerTool: (name, _c, handler) => handlers.set(name, handler), registerResource() {} },
    mitTexterzeugung({
      identity: null,
      scopedTenant: OWNER_TENANT,
      consultAllowed: true,
      language: "de",
    }),
  );
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    const status = (await handlers.get("get_call_status")({ call_id: CALL_ID, language: "de" })).structuredContent;
    const ergebnis = (await handlers.get("get_call_result")({ call_id: CALL_ID, language: "de" }))
      .structuredContent;
    return { status, ergebnis };
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
  }
}

async function mitInstanz(gespeichert, lauf) {
  const server = await starteInstanz(gespeichert);
  try {
    return await lauf(server);
  } finally {
    await new Promise((closed) => server.close(closed));
  }
}

test("Beendeter Anruf mit ausstehender Auswertung zeigt completed und sagt, dass das Ergebnis noch kommt", async () => {
  await mitInstanz(anruf({ auswertung: "offen" }), async (server) => {
    const { status, ergebnis } = await werkzeuge(server);
    assert.equal(status.status, "completed");
    assert.equal(ergebnis.result_summary, null, "ohne ausgewertetes Ergebnis liefert get_call_result keinen Wartetext");
    assert.equal(ergebnis.result_pending, true, "ohne ausgewertetes Ergebnis meldet get_call_result result_pending");
  });
});

test("Nach done der Konversation bleibt completed und die echte Zusammenfassung erscheint", async () => {
  const beendet = anruf({
    language: "de",
    summary: "Termin am Donnerstag",
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
  });
  await mitInstanz(beendet, async (server) => {
    const { status, ergebnis } = await werkzeuge(server);
    assert.equal(status.status, "completed");
    assert.equal(ergebnis.result_summary, "Termin am Donnerstag");
  });
});

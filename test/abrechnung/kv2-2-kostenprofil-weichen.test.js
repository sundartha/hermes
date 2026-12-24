import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { placeCall, captureConsole, TELNYX_TEST_OWNER_NUMBER } from "../helpers.js";
import { oeffneFassadeAufPglite, starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import * as ops from "../../src/store/state-ops.js";
import { KOSTENPROFIL, KOSTENPROFILE } from "../../src/begriffe/kostenarten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;

const BUDGET_KONFIG = {
  billing: {
    voiceTariffInboundCents: 6,
    defaultTenantBudgetCents: 150000,
    platformSpendCapCents: 300000,
    budgetMonthEnabled: false,
  },
  safety: { skipTwilioSignatureCheck: true },
  server: { publicUrl: "https://agent.test" },
  voice: {
    elevenLabsInbound: { enabled: false },
    inboundOwnerGreetingEnabled: false,
    inboundOwnerGreetingTenantIds: [],
  },
};

const fassadeDeps = (speicher) => ({
  store: speicher,
  config: BUDGET_KONFIG,
  audit: () => {},
  directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
  ttsStore: { takeOnce: () => null },
  lifecycle: {
    armMaxDurationTimer() {},
    reattachActiveCall: async () => ({ call: null, logUnknown: true }),
  },
  finishCall: async () => {},
  webhookEvents: () => ({ parseSpeechResult: () => "" }),
  providerFromHeaders: () => "telnyx",
  inboundSignatureVerifier: () => ({ verifyInboundSignature: () => true }),
  terminateAndBillCall: async () => {},
  billThunk: () => async () => {},
});

const { speicher, db } = await oeffneFassadeAufPglite();
await speicher.seedBootstrapNumber(
  TELNYX_TEST_OWNER_NUMBER.e164,
  BOOTSTRAP_TENANT_ID,
  TELNYX_TEST_OWNER_NUMBER.provider,
);

async function startBudgetRouter() {
  const { makeVoiceRoutes } = await import("../../src/anrufe/routen/voice.ts");
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(makeVoiceRoutes({ ...fassadeDeps(speicher), voiceRender: { render: () => "<Response/>" } }));
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    kostenprofilVon: async (twilioSid) => {
      const { rows } = await db.query("SELECT cost_profile FROM call WHERE twilio_sid = $1", [twilioSid]);
      return rows[0]?.cost_profile;
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function postIncoming(harness, callSid) {
  return abrufMitFrist(`${harness.url}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({
      CallSid: callSid,
      From: "+4915112345678",
      To: TELNYX_TEST_OWNER_NUMBER.e164,
    }),
  });
}

test("KV2-2-c4: Inbound-Budget-Zweig setzt costProfile=telnyx_inbound_budget", async () => {
  const harness = await startBudgetRouter();
  try {
    const res = await postIncoming(harness, "CAbudget");
    assert.equal(res.status, HTTP_OK);
    assert.equal(await harness.kostenprofilVon("CAbudget"), KOSTENPROFIL.TELNYX_INBOUND_BUDGET);
  } finally {
    await harness.stop();
  }
});

test("KV2-2-c7: der Inbound-Zweig liefert ein Profil aus der Registry", async () => {
  const budgetHarness = await startBudgetRouter();
  try {
    await postIncoming(budgetHarness, "CAc7b");
    const profil = await budgetHarness.kostenprofilVon("CAc7b");
    assert.ok(Object.hasOwn(KOSTENPROFILE, profil), `Profil '${profil}' steht nicht in der Registry`);
  } finally {
    await budgetHarness.stop();
  }
});

function seedCallState() {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = ops.createCall(state, {
    direction: "outbound",
    from: "+49",
    to: "+49",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  return { state, callId: call.id };
}

test("KV2-2-b1: ein unbekannter Profilwert wirft", () => {
  const { state, callId } = seedCallState();
  assert.throws(
    () => ops.recordCostProfile(state, callId, "quatsch"),
    /unbekanntes Kostenprofil/,
  );
});

test("KV2-2-b2: ein fehlendes Profil (null) wirft NICHT, changed=false, WARN-Zeile, call.costProfile bleibt null", async () => {
  const { state, callId } = seedCallState();
  let result;
  const lines = await captureConsole(() => {
    result = ops.recordCostProfile(state, callId, null);
  });
  assert.equal(result.changed, false);
  assert.equal(result.call.costProfile, null);
  assert.ok(
    lines.some((line) => line.includes("[kostenprofil] fehlt")),
    `WARN-Zeile fehlt: ${JSON.stringify(lines)}`,
  );
});

test("KV2-2-b3 (Regression): ein Anruf entsteht auch ohne jeden recordCostProfile-Aufruf", () => {
  const { state, callId } = seedCallState();
  const call = ops.getCall(state, callId);
  assert.equal(call.status, "active");
  assert.equal(call.costProfile, null);
});

test("KV2-2-b4 (set-once): zweimal setzen - der erste Wert bleibt, changed=false beim zweiten", () => {
  const { state, callId } = seedCallState();
  const first = ops.recordCostProfile(state, callId, KOSTENPROFIL.TELNYX_BUDGET);
  assert.equal(first.changed, true);
  assert.equal(first.call.costProfile, KOSTENPROFIL.TELNYX_BUDGET);
  const second = ops.recordCostProfile(state, callId, KOSTENPROFIL.EL_CONVAI_SIP);
  assert.equal(second.changed, false);
  assert.equal(second.call.costProfile, KOSTENPROFIL.TELNYX_BUDGET, "der erste Wert bleibt");
});

test("KV2-2-e1: costProfile-Weiche bewegt weder usage.costCents noch usageEvents", async () => {
  const attrappe = await starteErfolgreicheAttrappe("kv22", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufPglite({ env: attrappe.env, ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  try {
    const ownerUsage = async () => (await srv.leseSpeicher()).usage.owner;
    const vorherCostCents = (await ownerUsage()).costCents;
    const nutzungsereignisse = async () => JSON.stringify((await srv.sql("SELECT id, quantity, cost_cents FROM usage_event ORDER BY id")).rows);
    const vorherEvents = await nutzungsereignisse();
    const res = await placeCall(srv);
    assert.equal(res.status, HTTP_OK);
    assert.equal(
      (await ownerUsage()).costCents,
      vorherCostCents,
      "das Setzen des Kostenprofils darf usage.costCents NICHT veraendern",
    );
    assert.equal(await nutzungsereignisse(), vorherEvents, "das Setzen des Kostenprofils schreibt kein usage_event");
  } finally {
    await srv.stop();
    await attrappe.close();
  }
});

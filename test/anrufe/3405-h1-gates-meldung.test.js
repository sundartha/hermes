import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const TENANT = "T";
const VALID_TO = "+491711234567";
const OBJECTIVE = "Termin vereinbaren";
const OPENING_SENTENCE = "Es geht um Folgendes: Termin vereinbaren.";
const HTTP_SERVICE_UNAVAILABLE = 503;

let makeCallRoutes;
let makeLeitungsplaetze;

before(async () => {
  schalteNebenkanaeleAb();
  ({ speicher: { makeLeitungsplaetze } } = await oeffneFassadeAufPglite());
  ({ makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts"));
});

function kettenStore() {
  return mitSperreGelesen({
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({
      numbers: [vorspannSeedNummer({ tenantId: TENANT, nummer: "+491700000000", registrierung: "phnum_secp6" })],
    }),
    activeCallsFor: () => [],
    activeCallsForSql: async () => [],
    persistCall: async () => {},
  });
}

function testConfig(overrides = {}) {
  return withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    multiTenant: false,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    ...overrides,
  });
}

async function postCall({ store, config, wurf }) {
  const attrappe = vorspannDiAttrappe();
  const outboundGates = [{ name: "kyc", run: async () => { throw wurf; } }];
  const callQuotaDenial = () => null;
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: makeLeitungsplaetze(),
      config,
      audit: () => {},
      outboundGates,
      callQuotaDenial,
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: () => TENANT,
        requireTenant: () => TENANT,
        tenantOwnsCall: () => true,
      },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: VALID_TO, objective: OBJECTIVE, opening_sentence: OPENING_SENTENCE }),
    });
    return { status: res.status, body: await res.json(), wahlversuche: attrappe.gewaehlt.length };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("wirft eine Sperre undefined statt eines Fehlers, wird der Anruf abgelehnt und nicht gewählt", async (t) => {
  t.mock.method(console, "error", () => {});
  const { status, body, wahlversuche } = await postCall({ store: kettenStore(), config: testConfig(), wurf: undefined });
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(body.error, "gate_error");
  assert.equal(wahlversuche, 0);
});

import assert from "node:assert/strict";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_FORBIDDEN = 403;

const TENANT_A_REGISTRIERUNG = "phnum_tenant_a_test";
const OBJECTIVE = "Termin am Donnerstag vereinbaren (EL-START)";

const TENANT_A = "tenant-a";
const SUBJECT_A = "sub-a";
const NUMBER_A = "+4915005559002";

const RESULT_POLL_MS = "150";

function seedOwner(tenantOverrides = {}) {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ...tenantOverrides }],
  });
}

function seedTenantA({
  kycLevel = "card",
  ownerName = "Alice A",
  status = "active",
} = {}) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: TENANT_A,
        status,
        idpSubject: SUBJECT_A,
        ...(ownerName ? { ownerName } : {}),
        ...(kycLevel ? { kycLevel } : {}),
        ...kontingentSaat(),
      },
    ],
    numbers: [
      {
        id: "num_a",
        e164: NUMBER_A,
        tenantId: TENANT_A,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: TENANT_A_REGISTRIERUNG,
      },
    ],
    profiles: { [TENANT_A]: { maxCallsPerHour: null } },
  });
}

const usageBucket = (costEur) => ({
  inputTokens: 0,
  outputTokens: 0,
  costEur,
  calls: costEur ? 1 : 0,
});

const SPEND_OVER_CAP_EUR = 99;
const SPEND_NONE_EUR = 0;

function seedTenantAWithSpend(costEur) {
  const seed = seedTenantA();
  seed.usage = { [BOOTSTRAP_TENANT_ID]: usageBucket(0), [TENANT_A]: usageBucket(costEur) };
  return seed;
}

function placeCall(srv, identity, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, auftrag.language), ...auftrag }),
  });
}

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${TENANT_A}`,
  ELEVENLABS_RESULT_POLL_MS: RESULT_POLL_MS,
});

async function withVorspann(options, run) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ...options.env },
    seed: options.seed,
    ownerNumber: options.ownerNumber,
  });
  try {
    return await run({ srv });
  } finally {
    await srv.stop();
  }
}

const wahlen = ({ vorspannAttrappe }) => vorspannAttrappe.pfade.filter((pfad) => pfad === "/v2/calls").length;

const ownCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => call.goal === OBJECTIVE);

const MULTI = { MULTI_TENANT: "true" };

const GATE_FAELLE = [
  {
    id: "OUTBOUND_FROZEN",
    was: "globaler Notaus",
    status: HTTP_FORBIDDEN,
    fehler: /^frozen$/,
    scharf: { env: { OUTBOUND_FROZEN: "true" }, seed: seedOwner() },
    entschaerft: { env: { OUTBOUND_FROZEN: "false" }, seed: seedOwner() },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  },
  {
    id: "KYC",
    was: "Verifikation als Outbound-Permit (KYC-Stufe)",
    status: HTTP_FORBIDDEN,
    fehler: /^kyc$/,
    scharf: { seed: seedOwner({ kycLevel: "otp" }) },
    entschaerft: { seed: seedOwner({ kycLevel: "card" }) },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  },
  {
    id: "ABO",
    was: "Verifikation als Outbound-Permit (Abo/Tenant-Status)",
    status: HTTP_FORBIDDEN,
    fehler: /^abo$/,
    scharf: { env: MULTI, seed: seedTenantA({ status: "suspended" }), identity: SUBJECT_A },
    entschaerft: { env: MULTI, seed: seedTenantA({ status: "active" }), identity: SUBJECT_A },
  },
  {
    id: "KOSTENDECKE",
    was: "pro-Tenant-Kostendecke",
    status: HTTP_PAYMENT_REQUIRED,
    fehler: /^budget_tenant$/,
    scharf: { env: MULTI, seed: seedTenantAWithSpend(SPEND_OVER_CAP_EUR), identity: SUBJECT_A },
    entschaerft: { env: MULTI, seed: seedTenantAWithSpend(SPEND_NONE_EUR), identity: SUBJECT_A },
  },
];

const OWNER_NAME_FALL = {
  id: "AUFTRAGGEBER-NAME",
  was: "registrierter Auftraggeber-Name (Traeger der Offenlegung)",
  status: HTTP_FORBIDDEN,
  fehler: /^keine_identitaet$/,
  scharf: { env: MULTI, seed: seedTenantA({ ownerName: null }), identity: SUBJECT_A },
  entschaerft: { env: MULTI, seed: seedTenantA({ ownerName: "Alice A" }), identity: SUBJECT_A },
};

const laufOptionen = (fall, variante) => ({ ...fall[variante], ownerNumber: fall.ownerNumber });

async function assertGateBlockiert(fall) {
  await withVorspann(laufOptionen(fall, "scharf"), async ({ srv }) => {
    const res = await placeCall(srv, fall.scharf.identity, { language: "en" });
    assert.equal(res.status, fall.status, `Gate ${fall.id} muss ablehnen`);
    assert.match((await res.json()).error, fall.fehler, `Ablehnung aus dem Gate ${fall.id}`);
    assert.equal(
      wahlen(srv),
      0,
      `Gate ${fall.id}: die Wahl am Anbieter darf NIE erreicht werden`,
    );
    assert.equal((await ownCalls(srv)).length, 0, `Gate ${fall.id}: kein Call-Datensatz`);
  });
}

async function assertAnbieterErreicht(fall) {
  await withVorspann(laufOptionen(fall, "entschaerft"), async ({ srv }) => {
    const res = await placeCall(srv, fall.entschaerft.identity);
    assert.equal(
      res.status,
      HTTP_OK,
      `Positiv-Kontrolle ${fall.id}: derselbe Seed OHNE die gesenkte Achse muss durchgehen`,
    );
    assert.equal(
      wahlen(srv),
      1,
      `Positiv-Kontrolle ${fall.id}: genau EINE Wahl am Anbieter`,
    );
  });
}

for (const fall of GATE_FAELLE) {
  test(`EL-START T2 (${fall.id}): ${fall.was} sperrt auch den ElevenLabs-Zweig`, async (ctx) => {
    await ctx.test("scharf -> Ablehnung, kein Anrufstart am Anbieter, kein Call-Datensatz", () =>
      assertGateBlockiert(fall),
    );
    await ctx.test("entschaerft -> 200 und genau EIN Anrufstart (Positiv-Kontrolle)", () =>
      assertAnbieterErreicht(fall),
    );
  });
}

test("EL-START T5 (b): ohne registrierten Auftraggeber-Namen wird gar nicht erst gewaehlt", async (ctx) => {
  await ctx.test("scharf -> 403, kein Anrufstart am Anbieter", () =>
    assertGateBlockiert(OWNER_NAME_FALL),
  );
  await ctx.test("entschaerft -> 200 und genau EIN Anrufstart (Positiv-Kontrolle)", () =>
    assertAnbieterErreicht(OWNER_NAME_FALL),
  );
});

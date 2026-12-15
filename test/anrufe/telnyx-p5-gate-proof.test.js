import test from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite, starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { findPlan } from "../../src/plans.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const GATE_PROOF_ENV = Object.freeze({ FAKE_ORIGINATE: "true" });
const TELNYX_OWNER_NUMBER = { e164: "+4915005559001", provider: "telnyx" };
const TO = "+4915112345678";
const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A_TELNYX = "+4915005559002";

function seedOwnerTelnyx(tenantOverrides = {}) {
  return seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ...tenantOverrides }] });
}

function seedTenantATelnyx({ kycLevel = "card", ownerName = "Alice A", status = "active", profiles, calls = [] } = {}) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: A,
        status,
        idpSubject: SUB_A,
        ...(ownerName ? { ownerName } : {}),
        ...(kycLevel ? { kycLevel } : {}),
      },
    ],
    numbers: [
      { id: "num_a", e164: NUM_A_TELNYX, tenantId: A, provider: "telnyx", status: "active", providerNumberId: null },
    ],
    profiles: profiles ?? { [A]: { maxCallsPerHour: null } },
    calls,
  });
}

const bucket = (costEur) => ({ inputTokens: 0, outputTokens: 0, costEur, calls: costEur ? 1 : 0 });
const STARTER_MIN = findPlan("starter").includedMinutes;
const fiveDaysAgoSec = Math.floor(Date.now() / 1000) - 5 * 86400;
const voiceMinuteEvent = (tenantId, quantity) => ({
  id: `ue_${tenantId}`,
  tenantId,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity,
  costCents: 0,
  occurredAt: new Date().toISOString(),
  stripeMeterSent: false,
});

const REQUEST_OBJECTIVE = "Termin vereinbaren (P5-Gate-Beweis)";
async function placeCallFlagOn({ env = {}, seed, ownerNumber, identity, to = TO, status, grund, starter = starteHermesAufPglite }) {
  const srv = await starter({ env: { ...GATE_PROOF_ENV, ...env }, seed, ownerNumber });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(identity ? { "X-Internal-Identity": identity } : {}) },
      body: JSON.stringify({ to, objective: REQUEST_OBJECTIVE, opening_sentence: `Here's what I'm calling about: ${REQUEST_OBJECTIVE}.`, language: "en" }),
    });
    assert.equal(res.status, status, `erwartete Deny-Antwort fuer Gate "${grund}"`);
    const created = (await srv.leseSpeicher()).calls.filter((c) => c.goal === REQUEST_OBJECTIVE);
    assert.equal(created.length, 0, `Gate "${grund}": Origination nicht erreicht -> kein Call-Record`);
    return res;
  } finally {
    await srv.stop();
  }
}

test("Gate 0 FROZEN: OUTBOUND_FROZEN=true blockt (403)", async () => {
  const res = await placeCallFlagOn({
    env: { OUTBOUND_FROZEN: "true" },
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    status: 403,
    grund: "frozen",
  });
  assert.equal((await res.json()).error, "frozen", "error ist die Kennung des Sperrgrunds");
});

test("Gate 1 TENANT_REJECT: unbekannte Identitaet blockt (403)", async () => {
  await placeCallFlagOn({
    env: { MULTI_TENANT: "true" },
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    identity: "sub-voellig-unbekannt",
    status: 403,
    grund: "tenant_unbekannt",
  });
});

test("Gate 2 KYC: kyc_level<card (otp) blockt (403)", async () => {
  const res = await placeCallFlagOn({
    seed: seedOwnerTelnyx({ kycLevel: "otp" }),
    ownerNumber: TELNYX_OWNER_NUMBER,
    status: 403,
    grund: "kyc",
  });
  assert.match((await res.json()).error, /KYC/i);
});

test("Gate 3 ownerName: fehlender Auftraggeber-Name blockt (403)", async () => {
  const res = await placeCallFlagOn({
    env: { MULTI_TENANT: "true" },
    seed: seedTenantATelnyx({ ownerName: null }),
    identity: SUB_A,
    status: 403,
    grund: "keine_identitaet",
  });
  assert.equal((await res.json()).error, "keine_identitaet", "error ist die Kennung des Sperrgrunds");
});

test("Gate 4 Denylist: Notruf-Kurzwahl blockt (403)", async () => {
  const res = await placeCallFlagOn({
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    to: "112",
    status: 403,
    grund: "denylist",
  });
  assert.equal((await res.json()).error, "denylist", "error ist die Kennung denylist, kein Satz");
});

test("Gate 5 E.164: nicht-E.164-Ziel blockt (400)", async () => {
  await placeCallFlagOn({
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    to: "12345",
    status: 400,
    grund: "format",
  });
});

test("Gate 6 Land: Ziel ausserhalb ALLOWED_COUNTRY_CODES blockt (403)", async () => {
  const res = await placeCallFlagOn({
    env: { ALLOWED_COUNTRY_CODES: "+49" },
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    to: "+12025550123",
    status: 403,
    grund: "land",
  });
  assert.equal((await res.json()).error, "land", "error ist die Kennung land, kein Satz");
});

test("Gate 7 Stundenlimit: MAX_CALLS_PER_HOUR erreicht blockt (429)", async () => {
  const res = await placeCallFlagOn({
    env: { MAX_CALLS_PER_HOUR: "1" },
    seed: seedState({ calls: [seedCall({ id: "c_recent" })] }),
    status: 429,
    grund: "stundenlimit",
  });
  assert.equal((await res.json()).error, "stundenlimit", "error ist die Kennung stundenlimit, kein Satz");
});

test("Gate 8 Profil-Limit 0: profil-loser Tenant (DEFAULT=0) blockt (429)", async () => {
  const res = await placeCallFlagOn({
    env: { MULTI_TENANT: "true" },
    seed: seedTenantATelnyx({ profiles: {} }),
    identity: SUB_A,
    status: 429,
    grund: "stundenlimit",
  });
  assert.equal((await res.json()).error, "stundenlimit", "error ist die Kennung stundenlimit, kein Satz");
});

test("Gate 9 Cooldown: per-(Tenant,Ziel)-Cap erreicht blockt (429)", async () => {
  const res = await placeCallFlagOn({
    env: { MULTI_TENANT: "true", PER_TARGET_CALL_CAP: "1" },
    seed: seedTenantATelnyx({ calls: [seedCall({ id: "c_prior", tenantId: A })] }),
    identity: SUB_A,
    status: 429,
    grund: "ziel_limit",
  });
  assert.equal((await res.json()).error, "ziel_limit", "error ist die Kennung ziel_limit, kein Satz");
});

test("Gate 10 Verifikation: suspendierter Tenant blockt (403, Defense-in-depth)", async () => {
  const res = await placeCallFlagOn({
    env: { MULTI_TENANT: "true" },
    seed: seedTenantATelnyx({ status: "suspended" }),
    identity: SUB_A,
    status: 403,
    grund: "abo",
  });
  assert.equal((await res.json()).error, "abo", "error ist die Kennung des Sperrgrunds");
});

test("Gate 11 Budget: erschoepftes Tenant-Budget blockt (402)", async () => {
  const seed = seedTenantATelnyx();
  seed.usage = { [BOOTSTRAP_TENANT_ID]: bucket(0), [A]: bucket(99) };
  const res = await placeCallFlagOn({
    env: { MULTI_TENANT: "true" },
    seed,
    identity: SUB_A,
    status: 402,
    grund: "budget",
  });
  assert.equal((await res.json()).error, "budget_tenant", "error ist die Kennung des Sperrgrunds");
});

test("Gate 12 Minuten: erschoepftes Plan-Kontingent blockt (402)", async () => {
  const seed = seedTenantATelnyx();
  const tenantA = seed.tenants.find((t) => t.id === A);
  tenantA.stripePlanSlug = "starter";
  tenantA.stripeCurrentPeriodStart = fiveDaysAgoSec;
  seed.usageEvents = [voiceMinuteEvent(A, STARTER_MIN)];
  const res = await placeCallFlagOn({
    env: {
      MULTI_TENANT: "true",
      PAYMENT_ENABLED: "true",
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_test_x",
      STRIPE_API_BASE: "http://127.0.0.1:9",
      NUMBER_SETUP_FEE_CENTS: "500",
      ...PLAN_PRICE_BOOT_ENV,
    },
    seed,
    identity: SUB_A,
    status: 402,
    grund: "minutes",
    starter: starteHermesAufPgliteMitNutzungsereignissen,
  });
  assert.equal((await res.json()).error, "minutes", "error ist die Kennung des Sperrgrunds");
});

test("Gate 13 Reserve: Worst-Case-Reserve > Cap blockt (402)", async () => {
  const res = await placeCallFlagOn({
    env: { MAX_BUDGET_EUR: "5", VOICE_TARIFF_DEFAULT_CENTS: "400" },
    seed: seedOwnerTelnyx(),
    ownerNumber: TELNYX_OWNER_NUMBER,
    to: "+12025550123",
    status: 402,
    grund: "reserve_ueber_rest",
  });
  assert.equal((await res.json()).error, "reserve_ueber_rest", "error ist die Kennung des Sperrgrunds, kein Betrag");
});

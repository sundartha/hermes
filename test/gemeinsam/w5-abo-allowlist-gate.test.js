import test, { after } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from ".././helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const TO = "+4915112345678";
const DENY_EMERGENCY = "112";
const DENY_PREMIUM = "+4990090012345";
const US = "+12025550123";
const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A = "+4915110000001";

const abbrechend = await starteAbbrechendeAttrappe("w5", [BOOTSTRAP_TENANT_ID, A]);
after(() => abbrechend.close());

const activeNumber = (id, e164, tenantId) => ({
  id,
  e164,
  tenantId,
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: "phnum_" + id,
});

function seed({ kycLevel, status = "active", calls = [], profiles = { [A]: { maxCallsPerHour: null } } } = {}) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: A,
        status,
        idpSubject: SUB_A,
        ownerName: "Alice A",
        ...kontingentSaat(),
        ...(kycLevel ? { kycLevel } : {}),
      },
    ],
    numbers: [activeNumber("num_a", NUM_A, A)],
    calls,
    profiles,
  });
}

const placeCall = (srv, identity, to = TO) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" }),
  });

const outboundCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound");
const recent = () => new Date().toISOString();
const MT = { MULTI_TENANT: "true" };

test("W5-1: aktiver Subscriber (kyc=card) waehlt beliebiges Ziel OHNE ALLOWED_NUMBERS-Eintrag", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, ...MT }, seed: seed({ kycLevel: "card" }) });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 500, "Abo+KYC ersetzt die statische Allowlist -> alle Gates passiert");
    const call = (await outboundCalls(srv)).find((c) => c.tenantId === A);
    assert.ok(call, "Call mit tenantId=A erzeugt (Allowlist abo-erfuellt)");
    assert.equal(call.from, NUM_A, "unter eigener Nummer");
    assert.equal(call.to, TO);
  } finally {
    await srv.stop();
  }
});

test("W5-2: aktiver Subscriber -> Notruf trotzdem 400, Bezahlnummer trotzdem 403, kein Call", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { FAKE_ORIGINATE_ELEVENLABS: "false", ...MT }, seed: seed({ kycLevel: "card" }) });
  try {
    const notruf = await placeCall(srv, SUB_A, DENY_EMERGENCY);
    assert.equal(notruf.status, 400, "der Notruf wird trotz Abo abgelehnt");
    assert.deepEqual(await notruf.json(), { error: "invalid_e164", reason: "format" });
    const bezahlnummer = await placeCall(srv, SUB_A, DENY_PREMIUM);
    assert.equal(bezahlnummer.status, 403, "die Bezahlnummer bleibt trotz Abo gesperrt");
    assert.equal((await bezahlnummer.json()).error, "denylist", "error ist die Kennung denylist, kein Satz");
    assert.equal((await outboundCalls(srv)).length, 0, "beide Ablehnungen kommen VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
});

test("W5-3: suspendierter Tenant -> 403 (Defense-in-depth), auch mit unrestricted-Profil", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { FAKE_ORIGINATE_ELEVENLABS: "false", ...MT },
    seed: seed({ kycLevel: "card", status: "suspended", profiles: { [A]: { unrestricted: true, maxCallsPerHour: null } } }),
  });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "suspended -> hart abgewiesen, trotz unrestricted-Profil");
    assert.equal((await res.json()).error, "abo", "error ist die Kennung des Sperrgrunds");
    assert.equal((await outboundCalls(srv)).length, 0, "Reject VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
});

test("W5-4: aktiver Subscriber kyc<card (otp) -> 403 KYC, Lockerung greift NICHT", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { FAKE_ORIGINATE_ELEVENLABS: "false", ...MT }, seed: seed({ kycLevel: "otp" }) });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "otp < card -> KYC-Gate sperrt, Abo-Lockerung verlangt card");
    assert.match((await res.json()).error, /KYC/i);
    assert.equal((await outboundCalls(srv)).length, 0);
  } finally {
    await srv.stop();
  }
});

test("W5-5a: Owner ist via Boot-Seed Subscriber -> passiert OHNE ALLOWED_NUMBERS (Pfad 2, 500)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: abbrechend.env, seed: seed({}) });
  try {
    const res = await placeCall(srv, null);
    assert.equal(res.status, 500, "Owner als Subscriber -> Allowlist-Bypass (Pfad 2), bis Originate");
    assert.equal((await outboundCalls(srv))[0].tenantId, BOOTSTRAP_TENANT_ID);
  } finally {
    await srv.stop();
  }
});

test("W5-6a: aktiver Subscriber -> Land-Gate greift weiter (US -> 403 grund=land)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { FAKE_ORIGINATE_ELEVENLABS: "false", ...MT, ALLOWED_COUNTRY_CODES: "+49" },
    seed: seed({ kycLevel: "card" }),
  });
  try {
    const res = await placeCall(srv, SUB_A, US);
    assert.equal(res.status, 403, "Abo lockert NUR die Allowlist, nicht das Land-Gate");
    assert.equal((await res.json()).error, "land", "error ist die Kennung land, kein Satz");
    assert.equal((await outboundCalls(srv)).filter((c) => c.tenantId === A).length, 0);
  } finally {
    await srv.stop();
  }
});

test("W5-6b: aktiver Subscriber -> Stundenlimit (pro Tenant) greift weiter (429)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { FAKE_ORIGINATE_ELEVENLABS: "false", ...MT, MAX_CALLS_PER_HOUR: "1" },
    seed: seed({
      kycLevel: "card",
      calls: [seedCall({ id: "c_recent", startedAt: recent(), tenantId: A })],
    }),
  });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 429, "Abo lockert NUR die Allowlist, nicht das Stundenlimit");
    assert.equal((await res.json()).error, "stundenlimit", "error ist die Kennung stundenlimit, kein Satz");
  } finally {
    await srv.stop();
  }
});

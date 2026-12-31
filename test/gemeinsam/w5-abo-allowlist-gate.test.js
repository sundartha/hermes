import test, { after } from "node:test";
import assert from "node:assert/strict";
import { seedState } from ".././helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const TO = "+4915112345678";
const BETREIBERNUMMER = "+15005550006";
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

function seed({ kycLevel, status = "active", profiles = { [A]: { maxCallsPerHour: null } } } = {}) {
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
    profiles,
  });
}

const placeCall = (srv, identity) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" }),
  });

const outboundCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound");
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

test("W5-5a: Owner ist via Boot-Seed Subscriber -> passiert OHNE ALLOWED_NUMBERS (Pfad 2, 500)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: abbrechend.env, seed: seed({}) });
  try {
    const res = await placeCall(srv, null);
    assert.equal(res.status, 500, "Owner als Subscriber -> Allowlist-Bypass (Pfad 2), bis Originate");
    const [call] = await outboundCalls(srv);
    assert.equal(call.tenantId, BOOTSTRAP_TENANT_ID);
    assert.equal(call.from, BETREIBERNUMMER, "der Betreiber ruft mit seiner eigenen Nummer an");
  } finally {
    await srv.stop();
  }
});

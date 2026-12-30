import { after, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TO = "+4915112345678";
const OWNER_NUMBER = "+15005550006";
const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A = "+4915110000001";

const activeNumber = (id, e164, tenantId) => vorspannSeedNummer({ tenantId, nummer: e164, id });

const abbrechend = await starteAbbrechendeAttrappe("kyc", [BOOTSTRAP_TENANT_ID, A]);
after(() => abbrechend.close());

const PROVISIONED_PROFILE = { maxCallsPerHour: null };

function seedKyc(kycLevel) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: A, status: "active", idpSubject: SUB_A, ownerName: "Alice A", ...kontingentSaat(), ...(kycLevel ? { kycLevel } : {}) },
    ],
    numbers: [activeNumber("num_a", NUM_A, A)],
    profiles: { [A]: PROVISIONED_PROFILE },
  });
}

const placeCall = (srv, identity) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });

const FLAG_ON = { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_NUMBERS: TO };
const outboundCalls = async (srv) =>
  (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound" && c.to === TO);

test("Flag an: Tenant kyc_level<card (otp) -> 403 KYC-Reject, KEIN Call", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedKyc("otp") });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "otp < card -> Reject");
    assert.match((await res.json()).error, /KYC/i);
    assert.equal((await outboundCalls(srv)).length, 0, "Reject VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
});

test("Flag an: Tenant kyc_level>=card -> KYC passiert (erreicht Originate, offline 500)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedKyc("card") });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(
      res.status,
      500,
      "card passiert KYC+Gates+Budget -> scheitert erst am Offline-Originate",
    );
    const call = (await outboundCalls(srv)).find((c) => c.tenantId === A);
    assert.ok(call, "Call mit tenantId=A erzeugt (KYC passiert)");
    assert.equal(call.from, NUM_A, "unter eigener Nummer");
  } finally {
    await srv.stop();
  }
});

test("Flag an: Gate-Schnittmenge - kyc<card sperrt, OBWOHL alle anderen Gates frei waeren", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedKyc("none") });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "none sperrt trotz freier Nummer/Budget (Schnittmenge)");
    assert.equal((await outboundCalls(srv)).length, 0);
  } finally {
    await srv.stop();
  }
});

test("Flag an: Tenant OHNE kyc_level (Nicht-Subscriber, eigene Nummer) -> 403 (Toll-Fraud-Riegel)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedKyc(null) });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "fehlendes kyc_level -> fail-closed am KYC-Gate");
    assert.match((await res.json()).error, /KYC/i);
    assert.equal((await outboundCalls(srv)).length, 0, "Reject VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
});

test("Betreiber-Kanal (keine Identitaet): Owner-Pfad passiert via Boot-Seed id_verified (kein Selbst-Aussperren)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, ALLOWED_NUMBERS: TO }, seed: seedKyc("none") });
  try {
    const res = await placeCall(srv, null);
    assert.equal(res.status, 500, "identitaetslos -> tenantId=owner, Boot-Seed id_verified -> KYC passiert");
    const call = (await outboundCalls(srv))[0];
    assert.equal(call.tenantId, BOOTSTRAP_TENANT_ID);
    assert.equal(call.from, OWNER_NUMBER);
    const { rows: [owner] } = await srv.sql("SELECT kyc_level FROM tenant WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
    assert.equal(owner.kyc_level, "id_verified", "der Start setzt den Owner in der Datenbank auf id_verified");
  } finally {
    await srv.stop();
  }
});

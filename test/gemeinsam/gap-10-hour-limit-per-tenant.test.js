import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe, starteErfolgreicheAttrappe } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const A = "tenant-gap10-a",
  SUB_A = "sub-gap10-a",
  NUM_A = "+4915120000001";
const B = "tenant-gap10-b",
  SUB_B = "sub-gap10-b",
  NUM_B = "+4915120000002";
const TO = "+4915112345678";

const PROFILE = { maxCallsPerHour: null };
const MANDANTEN = [BOOTSTRAP_TENANT_ID, A, B];

const activeNumber = (id, e164, tenantId) => ({
  id,
  e164,
  tenantId,
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: `phnum_${id}`,
});

function seedTenants(calls = []) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: A, status: "active", idpSubject: SUB_A, ownerName: "Alice", kycLevel: "card", ...kontingentSaat() },
      { id: B, status: "active", idpSubject: SUB_B, ownerName: "Bob", kycLevel: "card", ...kontingentSaat() },
    ],
    numbers: [activeNumber("num_gap10_a", NUM_A, A), activeNumber("num_gap10_b", NUM_B, B)],
    profiles: { [A]: PROFILE, [B]: PROFILE },
    calls,
  });
}

const FLAG_ON = { MULTI_TENANT: "true", MAX_CALLS_PER_HOUR: "6", ...EL_OUTBOUND_BOOT_ENV };

function placeCall(srv, identity) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

test("Stundenlimit gilt PRO Tenant - Tenant B bleibt frei, obwohl Tenant A sein Limit (6) ausschoepft", async () => {
  const abgelehnt = await starteAblehnendeAttrappe(400, "gap10", MANDANTEN);
  const srv = await starteHermesAufTestdatenbank({ env: { ...FLAG_ON, ...abgelehnt.env }, seed: seedTenants() });
  try {
    for (let i = 1; i <= 6; i++) {
      const res = await placeCall(srv, SUB_A);
      assert.equal(res.status, 502, `A-Call ${i} muss das Gate passieren (Anbieter lehnt ab)`);
    }
    const resB = await placeCall(srv, SUB_B);
    assert.notEqual(
      resB.status,
      429,
      `Tenant B darf NICHT wegen Tenant A's Calls blockiert werden - hier: ${resB.status}`,
    );
  } finally {
    await srv.stop();
    await abgelehnt.close();
  }
});

test("der Ablehnungstext des Stundenlimits nennt keinen internen Env-Variablennamen", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...FLAG_ON, MAX_CALLS_PER_HOUR: "1" }, seed: seedTenants() });
  try {
    await placeCall(srv, SUB_A);
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 429, "Vorbedingung: das zweite A-Call trifft das Stundenlimit");
    const body = await res.json();
    assert.ok(
      !/MAX_CALLS_PER_HOUR/.test(body.error),
      `der Ablehnungstext darf keinen internen Env-Namen preisgeben; hier: "${body.error}"`,
    );
  } finally {
    await srv.stop();
  }
});

test("zwei Identitaeten desselben Tenants teilen sich EIN Stundenlimit", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...FLAG_ON, MAX_CALLS_PER_HOUR: "1" },
    seed: seedTenants([seedCall({ id: "c_other_identity", tenantId: A, requestedBy: "other-identity" })]),
  });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(
      res.status,
      429,
      "das Limit haengt am Tenant, nicht an der Identitaet - sonst waere es beliebig vervielfachbar",
    );
  } finally {
    await srv.stop();
  }
});

test("Ziel-Limit gilt PRO Tenant - Tenant B erreicht die Nummer, an der Tenant A sein Ziel-Limit ausgeschoepft hat", async () => {
  const zielLimit = 2;
  const frueheAnrufeVonA = Array.from({ length: zielLimit }, (_, i) =>
    seedCall({ id: `c_gap10_ziel_${i}`, tenantId: A, to: TO, status: "completed", requestedBy: SUB_A }),
  );
  const erfolgreich = await starteErfolgreicheAttrappe("gap10-ok", MANDANTEN);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...FLAG_ON, ...erfolgreich.env, PER_TARGET_CALL_CAP: String(zielLimit) },
    seed: seedTenants(frueheAnrufeVonA),
  });
  try {
    const resA = await placeCall(srv, SUB_A);
    assert.equal(resA.status, 429, "Vorbedingung: Tenant A steht an dieser Nummer am Ziel-Limit");
    assert.equal((await resA.json()).reason, "ziel_limit", "Vorbedingung: die Sperre von A kommt vom Ziel-Limit");
    const resB = await placeCall(srv, SUB_B);
    assert.equal(
      resB.status,
      200,
      `Tenant B muss das Ziel-Limit passieren (EL-Fake nimmt den Anruf an), A's Anrufe zaehlen nicht fuer B - hier: ${resB.status}`,
    );
  } finally {
    await srv.stop();
    await erfolgreich.close();
  }
});

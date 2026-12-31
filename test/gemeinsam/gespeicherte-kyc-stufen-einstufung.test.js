import { test } from "node:test";
import assert from "node:assert/strict";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();

async function gespeicherterMandant(id, kycLevel = null) {
  await db.query("INSERT INTO tenant (id, status, kyc_level) VALUES ($1, 'active', $2)", [id, kycLevel]);
  assert.equal(await store.ensureTenant(id), true);
  return id;
}

test("setKycLevel nimmt die gespeicherten Stufen none und otp als Text an und erkennt sie danach wieder", async () => {
  const id = await gespeicherterMandant("t_kyc_text");
  for (const stufe of ["none", "otp", "card", "id_verified"]) {
    await store.setKycLevel(id, stufe);
    assert.equal(await store.kycReached(id, stufe), true);
  }
});

test("Mandant mit gespeichertem kycLevel otp liegt über none und unter card", async () => {
  const id = await gespeicherterMandant("t_kyc_otp", "otp");
  assert.equal(await store.kycReached(id, "none"), true);
  assert.equal(await store.kycReached(id, "otp"), true);
  assert.equal(await store.kycReached(id, "card"), false);
  assert.equal(await store.tenantActiveSubscriber(id, "none"), true);
  assert.equal(await store.tenantActiveSubscriber(id, "card"), false);
});

test("Mandant mit gespeichertem kycLevel none erreicht weder otp noch card", async () => {
  const id = await gespeicherterMandant("t_kyc_none", "none");
  assert.equal(await store.kycReached(id, "none"), true);
  assert.equal(await store.kycReached(id, "otp"), false);
  assert.equal(await store.kycReached(id, "card"), false);
  assert.equal(await store.tenantActiveSubscriber(id, "otp"), false);
});

test("Mandant mit gespeichertem kycLevel card erreicht die Schwelle für ausgehende Anrufe", async () => {
  const id = await gespeicherterMandant("t_kyc_card", "card");
  assert.equal(await store.kycReached(id, "otp"), true);
  assert.equal(await store.kycReached(id, "card"), true);
  assert.equal(await store.kycReached(id, "id_verified"), false);
  assert.equal(await store.tenantActiveSubscriber(id, "card"), true);
});

test("Mandant mit gespeichertem kycLevel id_verified erreicht auch die Stufe card", async () => {
  const id = await gespeicherterMandant("t_kyc_geprueft", "id_verified");
  assert.equal(await store.kycReached(id, "card"), true);
});

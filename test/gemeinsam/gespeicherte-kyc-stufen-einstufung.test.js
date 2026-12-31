import { test } from "node:test";
import assert from "node:assert/strict";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();

const ERREICHTE_STUFEN = [
  { gespeichert: "none", none: true, otp: false, card: false, id_verified: false },
  { gespeichert: "otp", none: true, otp: true, card: false, id_verified: false },
  { gespeichert: "card", none: true, otp: true, card: true, id_verified: false },
  { gespeichert: "id_verified", none: true, otp: true, card: true, id_verified: true },
];

for (const { gespeichert, ...erwartet } of ERREICHTE_STUFEN) {
  test(`Ein aktiver Kunde mit der KYC-Stufe ${gespeichert} erreicht genau diese Stufe und alle darunter`, async () => {
    const id = `t_kyc_${gespeichert}`;
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
    await store.setKycLevel(id, gespeichert);

    const erreicht = {
      none: await store.kycReached(id, "none"),
      otp: await store.kycReached(id, "otp"),
      card: await store.kycReached(id, "card"),
      id_verified: await store.kycReached(id, "id_verified"),
    };
    assert.deepEqual(erreicht, erwartet, "erreichte Stufen");

    const freigeschaltet = {
      none: await store.tenantActiveSubscriber(id, "none"),
      otp: await store.tenantActiveSubscriber(id, "otp"),
      card: await store.tenantActiveSubscriber(id, "card"),
      id_verified: await store.tenantActiveSubscriber(id, "id_verified"),
    };
    assert.deepEqual(freigeschaltet, erwartet, "Freischaltung als aktiver Kunde");
  });
}

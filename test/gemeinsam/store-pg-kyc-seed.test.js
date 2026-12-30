import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";

const runnerFor = (db) => ({
  withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
});

async function dbKycLevel(db) {
  const rows = (await db.query(`SELECT kyc_level FROM tenant WHERE id = $1`, [BOOTSTRAP_TENANT_ID]))
    .rows;
  return rows[0]?.kyc_level ?? null;
}

test("pg: init() heilt den Owner auf id_verified, persistiert + idempotent re-hydriert", async () => {
  const db = await neueTestdatenbank();
  const store = makePgStore(runnerFor(db));
  await store.init();
  assert.equal(await store.kycReached(BOOTSTRAP_TENANT_ID, KYC_LEVEL.CARD), true, "Owner passiert KYC");
  assert.equal(await dbKycLevel(db), KYC_LEVEL.ID_VERIFIED, "kyc_level in der DB persistiert");

  const reopened = makePgStore(runnerFor(db));
  await reopened.init();
  assert.equal(await dbKycLevel(db), KYC_LEVEL.ID_VERIFIED, "persistiert re-hydriert");
  assert.equal(await reopened.kycReached(BOOTSTRAP_TENANT_ID, KYC_LEVEL.CARD), true, "Owner passiert KYC nach dem zweiten Start");
});

test("pg: explizit gesetztes kyc_level (card) wird vom Boot-Seed NICHT ueberschrieben", async () => {
  const db = await neueTestdatenbank();
  const store = makePgStore(runnerFor(db));
  await store.init();
  await store.setKycLevel(BOOTSTRAP_TENANT_ID, KYC_LEVEL.CARD);
  assert.equal(await dbKycLevel(db), KYC_LEVEL.CARD, "card gespeichert");

  const reopened = makePgStore(runnerFor(db));
  await reopened.init();
  assert.equal(await dbKycLevel(db), KYC_LEVEL.CARD, "Boot-Seed laesst gesetzten Wert unberuehrt");
});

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

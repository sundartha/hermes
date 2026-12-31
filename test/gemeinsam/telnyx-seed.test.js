import { test } from "node:test";
import assert from "node:assert/strict";
import { findActiveNumber } from "../../src/store/views.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { makePgStore } from "../../src/store/pg.js";
import { makePgTestStore } from ".././pg-helpers.js";
import { neueTestdatenbank } from ".././testdatenbank.js";

const TELNYX_NR = "+13125550100";

function pgStoreOn(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  return makePgStore(runner);
}

test("pg: ueber die Fassade geseedete Telnyx-Nummer ueberlebt Re-Hydrierung, provider=telnyx", async () => {
  const db = await neueTestdatenbank();
  const store1 = pgStoreOn(db);
  await store1.init();
  await store1.seedBootstrapNumber(TELNYX_NR, BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  const store2 = pgStoreOn(db);
  await store2.init();
  const num = findActiveNumber(await store2.nummernbildVon(BOOTSTRAP_TENANT_ID), BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.ok(num, "Telnyx-Nummer nach Re-Hydrierung vorhanden");
  assert.equal(num.e164, TELNYX_NR);
  assert.equal(num.provider, PROVIDER.TELNYX);
  assert.equal((await store2.numberRecordByE164(TELNYX_NR))?.tenantId, BOOTSTRAP_TENANT_ID, "ein Anruf an diese Nummer gehört dem Betreiber-Mandanten");
});

test("pg: frischer Store ohne Seed -> keine Telnyx-Nummer (fail-closed)", async () => {
  const { db } = await makePgTestStore();
  const rows = (await db.query(`SELECT e164 FROM number WHERE provider = $1`, [PROVIDER.TELNYX]))
    .rows;
  assert.equal(rows.length, 0, "ohne Seed kein Telnyx-Eintrag");
});

test("pg: Nummer mit Trennzeichen wird normalisiert geseedet (TD-2)", async () => {
  const db = await neueTestdatenbank();
  const store = pgStoreOn(db);
  await store.init();
  await store.seedBootstrapNumber("+49 151-1234 567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  const rows = (await db.query(`SELECT e164 FROM number WHERE e164 = $1`, ["+491511234567"])).rows;
  assert.equal(rows.length, 1, "normalisierte Form gespeichert (routbar)");
});

test("pg: leere Rufnummer -> keine Nummer (fail-closed)", async () => {
  const { store, db } = await makePgTestStore();
  await store.seedBootstrapNumber("", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.deepEqual((await db.query("SELECT e164 FROM number")).rows, []);
});

test("pg: Trennzeichen- und Klar-Form derselben Nummer -> 1 Zeile (Idempotenz, TD-2)", async () => {
  const { store, db } = await makePgTestStore();
  await store.seedBootstrapNumber("+49 151-1234 567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  await store.seedBootstrapNumber("+491511234567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.deepEqual((await db.query("SELECT e164 FROM number")).rows, [{ e164: "+491511234567" }]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDefaultState, seedBootstrapNumber } from "../../src/store/state-ops.js";
import { findActiveNumber } from "../../src/store/views.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { makePgStore } from "../../src/store/pg.js";
import { makePgTestStore } from ".././pg-helpers.js";
import { neuePglite } from ".././pglite-helfer.js";

const TELNYX_NR = "+13125550100";

test("json: gesetzte Telnyx-Nummer -> routbar, provider=telnyx", () => {
  const s = makeDefaultState();
  seedBootstrapNumber(s, TELNYX_NR, BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.equal(s.numbers.find((n) => n.e164 === TELNYX_NR && n.status === "active")?.tenantId, BOOTSTRAP_TENANT_ID);
  assert.equal(s.numbers.find((n) => n.e164 === TELNYX_NR).provider, PROVIDER.TELNYX);
});

test("json: leere Telnyx-Nummer -> kein Seed (fail-closed)", () => {
  const s = makeDefaultState();
  seedBootstrapNumber(s, "", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.equal(s.numbers.length, 0);
});

test("json: bestehende e164 gewinnt (idempotent, kein Duplikat)", () => {
  const s = makeDefaultState();
  seedBootstrapNumber(s, TELNYX_NR, BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  seedBootstrapNumber(s, TELNYX_NR, BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.equal(s.numbers.filter((n) => n.e164 === TELNYX_NR).length, 1);
});

test("json: Nummer mit Trennzeichen wird normalisiert -> routbar (TD-2)", () => {
  const s = makeDefaultState();
  seedBootstrapNumber(s, "+49 151-1234 567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.equal(s.numbers[0].e164, "+491511234567", "gespeicherte Form ist normalisiert");
  assert.equal(s.numbers.find((n) => n.e164 === "+491511234567" && n.status === "active")?.tenantId, BOOTSTRAP_TENANT_ID);
});

test("json: Trennzeichen- und Klar-Form derselben Nummer -> 1 Zeile (Idempotenz, TD-2)", () => {
  const s = makeDefaultState();
  seedBootstrapNumber(s, "+49 151-1234 567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  seedBootstrapNumber(s, "+491511234567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.equal(s.numbers.length, 1, "Idempotenz-Check laeuft gegen die normalisierte Form");
});

function pgStoreOn(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  return makePgStore(runner);
}

test("pg: ueber die Fassade geseedete Telnyx-Nummer ueberlebt Re-Hydrierung, provider=telnyx", async () => {
  const db = await neuePglite();
  const store1 = pgStoreOn(db);
  await store1.init();
  await store1.seedBootstrapNumber(TELNYX_NR, BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  await store1.save();
  const store2 = pgStoreOn(db);
  await store2.init();
  const num = findActiveNumber(store2.load(), BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  assert.ok(num, "Telnyx-Nummer nach Re-Hydrierung vorhanden");
  assert.equal(num.e164, TELNYX_NR);
  assert.equal(num.provider, PROVIDER.TELNYX);
});

test("pg: frischer Store ohne Seed -> keine Telnyx-Nummer (fail-closed)", async () => {
  const { db } = await makePgTestStore();
  const rows = (await db.query(`SELECT e164 FROM number WHERE provider = $1`, [PROVIDER.TELNYX]))
    .rows;
  assert.equal(rows.length, 0, "ohne Seed kein Telnyx-Eintrag");
});

test("pg: Nummer mit Trennzeichen wird normalisiert geseedet (TD-2)", async () => {
  const db = await neuePglite();
  const store = pgStoreOn(db);
  await store.init();
  await store.seedBootstrapNumber("+49 151-1234 567", BOOTSTRAP_TENANT_ID, PROVIDER.TELNYX);
  await store.save();
  const rows = (await db.query(`SELECT e164 FROM number WHERE e164 = $1`, ["+491511234567"])).rows;
  assert.equal(rows.length, 1, "normalisierte Form gespeichert (routbar)");
});

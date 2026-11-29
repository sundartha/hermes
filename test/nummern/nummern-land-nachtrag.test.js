import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore } from "../../src/store/pg.js";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { makePgTestStore } from "../pg-helpers.js";
import * as ops from "../../src/store/state-ops.js";

const TENANT = "tenant_land";

async function neuOeffnen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function nummer(id, e164) {
  return { id, e164, tenantId: TENANT, provider: PROVIDER.TELNYX, status: NUMBER_STATUS.ACTIVE, country: null };
}

test("Nummernland-Nachtrag beim Start: Land aus der Nummer, Nummer ohne erkennbares Land bleibt leer, keine Sprache an der Nummer", async () => {
  const { store, db } = await makePgTestStore();
  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Maria" });
  s.numbers.push(nummer("num_fr", "+33612345678"), nummer("num_unbekannt", "+999000111"));
  await store.save();
  await db.query("UPDATE number SET language = NULL");
  const zeilen = [];
  const original = console.log;
  console.log = (...teile) => zeilen.push(teile.join(" "));
  let danach;
  try {
    danach = await neuOeffnen(db);
  } finally {
    console.log = original;
  }
  const nummern = danach.load().numbers;
  assert.equal(nummern.find((n) => n.id === "num_fr").country, "FR");
  assert.equal(nummern.find((n) => n.id === "num_unbekannt").country ?? null, null);
  const { rows } = await db.query("SELECT id, language FROM number WHERE id IN ('num_fr', 'num_unbekannt') ORDER BY id");
  assert.deepEqual(rows, [{ id: "num_fr", language: null }, { id: "num_unbekannt", language: null }]);
  assert.deepEqual(zeilen.filter((z) => z.includes("number geo backfill")), ["[migrate] number geo backfill: 1 Zeile(n) geheilt"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore, makePgStore, legeMandantAn } from "../pg-helpers.js";

const TENANT = "tenant_land";

async function neuOeffnen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

test("Nummernland-Nachtrag beim Start: Land aus der Nummer, Nummer ohne erkennbares Land bleibt leer, keine Sprache an der Nummer", async () => {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT);
  await db.query(
    `INSERT INTO number (id, tenant_id, provider, status, e164) VALUES ('num_fr', $1, 'telnyx', 'active', '+33612345678'), ('num_unbekannt', $1, 'telnyx', 'active', '+999000111')`,
    [TENANT],
  );
  const zeilen = [];
  const original = console.log;
  console.log = (...teile) => zeilen.push(teile.join(" "));
  try {
    await neuOeffnen(db);
  } finally {
    console.log = original;
  }
  const { rows } = await db.query("SELECT id, country, language FROM number WHERE id IN ('num_fr', 'num_unbekannt') ORDER BY id");
  assert.deepEqual(rows, [
    { id: "num_fr", country: "FR", language: null },
    { id: "num_unbekannt", country: null, language: null },
  ]);
  assert.deepEqual(zeilen.filter((z) => z.includes("number geo backfill")), ["[migrate] number geo backfill: 1 Zeile(n) geheilt"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";

const { store, db } = await makePgTestStore();

test("Hermes liest das Land eines Kunden aus der Kundenzeile, ohne Kundenzeile ist es null", async () => {
  await db.query("INSERT INTO tenant (id, status, country) VALUES ('t_land', 'active', 'FR')");

  assert.equal((await store.kunde("t_land")).country, "FR");
  assert.equal((await store.kunde("t_unbekannt")).country, null);
});

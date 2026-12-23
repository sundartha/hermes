import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_ohne_sprache";

test("tenantGeo liefert nur das Land", async () => {
  const { store, db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [MANDANT]);
  const { mandantProfil } = speicherBereiche(store);
  assert.deepEqual(await mandantProfil.tenantGeo(MANDANT), { country: null });
  await db.query("UPDATE tenant SET country = 'FR' WHERE id = $1", [MANDANT]);
  assert.deepEqual(await mandantProfil.tenantGeo(MANDANT), { country: "FR" });
  assert.deepEqual(await mandantProfil.tenantGeo("unbekannt"), { country: null });
});

test("setTenantGeo speichert Land und Zeitzone, eine mitgegebene Sprache nicht", async () => {
  const { store, db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [MANDANT]);
  await store.setTenantGeo(MANDANT, { country: "AT", defaultLanguage: "fr", timezone: "Europe/Vienna" });
  const kunde = await store.kunde(MANDANT);
  assert.equal(kunde.country, "AT");
  assert.equal(kunde.timezone, "Europe/Vienna");
  assert.equal("defaultLanguage" in kunde, false);
});

test("Postgres: setTenantGeo mit Sprache schreibt nur das Land", async () => {
  const { store, db } = await makePgTestStore();
  store.load().tenants.push({ id: MANDANT, status: "active", defaultLanguage: "de" });
  await store.save();
  await store.setTenantGeo(MANDANT, { country: "FR", defaultLanguage: "fr" });
  await store.save();
  const zeile = (await db.query("SELECT country FROM tenant WHERE id = $1", [MANDANT])).rows[0];
  assert.deepEqual(zeile, { country: "FR" });
});

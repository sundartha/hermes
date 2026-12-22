import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_ohne_sprache";

test("tenantGeo liefert nur das Land, auch wenn eine alte Sprache am Mandanten steht", async () => {
  const { store } = await makePgTestStore();
  store.load().tenants.push({ id: MANDANT, status: "active" });
  assert.deepEqual(store.tenantGeo(MANDANT), { country: null });
  Object.assign(store.load().tenants.find((t) => t.id === MANDANT), { defaultLanguage: "fr", country: "FR" });
  assert.deepEqual(store.tenantGeo(MANDANT), { country: "FR" });
  assert.deepEqual(store.tenantGeo("unbekannt"), { country: null });
});

test("setTenantGeo speichert Land und Zeitzone, eine mitgegebene Sprache nicht", async () => {
  const { store } = await makePgTestStore();
  store.load().tenants.push({ id: MANDANT, status: "active" });
  await store.save();
  await store.drainFlushes();
  await store.setTenantGeo(MANDANT, { country: "AT", defaultLanguage: "fr", timezone: "Europe/Vienna" });
  const mandant = store.load().tenants.find((t) => t.id === MANDANT);
  assert.equal(mandant.country, "AT");
  assert.equal(mandant.timezone, "Europe/Vienna");
  assert.equal("defaultLanguage" in mandant, false);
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

import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_ohne_sprache";

async function neuOeffnen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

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
  store.setTenantGeo(MANDANT, { country: "AT", defaultLanguage: "fr", timezone: "Europe/Vienna" });
  const mandant = store.load().tenants.find((t) => t.id === MANDANT);
  assert.equal(mandant.country, "AT");
  assert.equal(mandant.timezone, "Europe/Vienna");
  assert.equal("defaultLanguage" in mandant, false);
});

test("Postgres: setTenantGeo mit Sprache schreibt die Spalte default_language nicht", async () => {
  const { store, db } = await makePgTestStore();
  store.load().tenants.push({ id: MANDANT, status: "active", defaultLanguage: "de" });
  await store.save();
  store.setTenantGeo(MANDANT, { country: "FR", defaultLanguage: "fr" });
  await store.save();
  const zeile = (await db.query("SELECT country, default_language FROM tenant WHERE id = $1", [MANDANT])).rows[0];
  assert.deepEqual(zeile, { country: "FR", default_language: null });
});

test("Postgres: eine alte Spalte default_language wird beim Laden nicht in den Mandanten gelesen", async () => {
  const { db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status, country, default_language) VALUES ($1, 'active', 'FR', 'fr')", [MANDANT]);
  const offen = await neuOeffnen(db);
  const mandant = offen.load().tenants.find((t) => t.id === MANDANT);
  assert.equal(mandant.country, "FR");
  assert.equal("defaultLanguage" in mandant, false);
  assert.deepEqual(offen.tenantGeo(MANDANT), { country: "FR" });
});

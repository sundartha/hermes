import assert from "node:assert/strict";
import { test } from "node:test";

import { makeDefaultState, registerTenant, setTenantGeo, tenantGeo, findTenant } from "../../src/store/state-ops.js";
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

test("tenantGeo liefert nur das Land, auch wenn eine alte Sprache am Mandanten steht", () => {
  const s = makeDefaultState();
  registerTenant(s, MANDANT);
  assert.deepEqual(tenantGeo(s, MANDANT), { country: null });
  findTenant(s, MANDANT).defaultLanguage = "fr";
  findTenant(s, MANDANT).country = "FR";
  assert.deepEqual(tenantGeo(s, MANDANT), { country: "FR" });
  assert.deepEqual(tenantGeo(s, "unbekannt"), { country: null });
});

test("setTenantGeo speichert Land und Zeitzone, eine mitgegebene Sprache nicht", () => {
  const s = makeDefaultState();
  registerTenant(s, MANDANT);
  setTenantGeo(s, MANDANT, { country: "AT", defaultLanguage: "fr", timezone: "Europe/Vienna" });
  const mandant = findTenant(s, MANDANT);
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

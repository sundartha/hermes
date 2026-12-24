import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { makePgStore } from "../../src/store/pg.js";
import { speicherBereiche } from "../../src/store.js";
import { DEFAULT_TIMEZONE, resolveTimezone } from "../../src/begriffe/sprache-zeit.ts";
import { timezoneForCountry, tenantGeoForCountry } from "../../src/kundenkonto/geo/resolve.ts";

const A = "tenant_a";

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

test("timezoneForCountry: bekannte Laender -> ihre Zone, unbekannt/leer -> DEFAULT_TIMEZONE", () => {
  assert.equal(timezoneForCountry("DE"), "Europe/Berlin");
  assert.equal(timezoneForCountry("US"), "America/New_York");
  assert.equal(timezoneForCountry("xx"), DEFAULT_TIMEZONE);
  assert.equal(timezoneForCountry(null), DEFAULT_TIMEZONE);
  assert.equal(timezoneForCountry(""), DEFAULT_TIMEZONE);
});

test("tenantGeoForCountry: DE liefert Land und Zeitzone", () => {
  assert.deepEqual(tenantGeoForCountry("DE"), {
    country: "DE",
    timezone: "Europe/Berlin",
  });
});

test("tenantGeoForCountry: US -> Land + America/New_York, ohne Sprache", () => {
  assert.deepEqual(tenantGeoForCountry("US"), { country: "US", timezone: "America/New_York" });
});

test("resolveTimezone: gueltige IANA-Zone durchgereicht, Muell/leer/non-string -> DEFAULT_TIMEZONE, kein Throw", () => {
  assert.equal(resolveTimezone("Europe/Paris"), "Europe/Paris");
  assert.equal(resolveTimezone("Mars/Olympus"), DEFAULT_TIMEZONE);
  assert.equal(resolveTimezone(""), DEFAULT_TIMEZONE);
  assert.equal(resolveTimezone(null), DEFAULT_TIMEZONE);
  assert.equal(resolveTimezone(42), DEFAULT_TIMEZONE);
  assert.doesNotThrow(() =>
    new Date().toLocaleString("de-DE", { timeZone: resolveTimezone("Mars/Olympus") }),
  );
});

test("setTenantGeo: selektiver Patch, tenantGeo() bleibt ohne timezone (D2)", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [A]);
  const { mandantProfil } = speicherBereiche(store);
  await store.setTenantGeo(A, { timezone: "Pacific/Auckland" });
  assert.equal(await store.tenantTimezone(A), "Pacific/Auckland");
  assert.deepEqual(await mandantProfil.tenantGeo(A), { country: null }, "country bleibt vom timezone-Patch unberuehrt");

  await store.setTenantGeo(A, { country: "FR" });
  assert.deepEqual(await mandantProfil.tenantGeo(A), { country: "FR" });
  assert.equal(await store.tenantTimezone(A), "Pacific/Auckland", "timezone bleibt vom geo-Patch unberuehrt");
});

test("pg: setTenantGeo({timezone}) ueberlebt Flush + Re-Hydrierung", async () => {
  const { store, db } = await makePgTestStore();
  await store.setTenantGeo("owner", { timezone: "Europe/Paris" });
  await store.save();
  const reopened = await reopen(db);
  assert.equal(await reopened.tenantTimezone("owner"), "Europe/Paris");
});

test("pg: Owner ohne Timezone -> tenantTimezone liefert null (kein Backfill)", async () => {
  const { store } = await makePgTestStore();
  assert.equal(await store.tenantTimezone("owner"), null);
});

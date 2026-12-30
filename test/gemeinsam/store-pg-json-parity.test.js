import { test, before } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";

let makePgStore, BOOTSTRAP;

before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

const newCall = (over = {}) => ({
  direction: "outbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP,
  ...over,
});

const SHA256_HEX_LAENGE = 64;
const FIXTURE_FAKTEN = 2;
const OPENING_LINE_FIXTURE = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
const LOOKUP_QUERY_FIXTURE = "opening hours Grove Street Auto Repair Portland";

async function pgOpeningLookupRoundtrip() {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall({ openingLine: OPENING_LINE_FIXTURE }));
  const seq = await store.recordCallLookup(created.id, LOOKUP_QUERY_FIXTURE);
  await store.finishCallLookup(created.id, seq, { ok: true, factCount: FIXTURE_FAKTEN, dauerMs: 812 });
  const reopened = makePgStore(runner);
  await reopened.init();
  const call = await reopened.leseCall(created.id);
  return {
    openingLine: call.openingLine,
    openingLineSha256: call.openingLineSha256,
    lookupLog: call.lookupLog,
  };
}

test("openingLine/Hash/lookupLog: pg-Roundtrip erhaelt alle drei (inkl. Umlaute)", async () => {
  const got = await pgOpeningLookupRoundtrip();
  assert.equal(got.openingLine, OPENING_LINE_FIXTURE);
  assert.equal(typeof got.openingLineSha256, "string");
  assert.equal(got.openingLineSha256.length, SHA256_HEX_LAENGE);
  assert.equal(got.lookupLog.length, 1);
  assert.deepEqual(got.lookupLog[0].query, LOOKUP_QUERY_FIXTURE);
  assert.equal(got.lookupLog[0].ok, true);
  assert.equal(got.lookupLog[0].factCount, FIXTURE_FAKTEN);
});

const COST_PROFILE_FIXTURE = "el_convai_sip";

async function pgCostProfileRoundtrip() {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.recordCostProfile(created.id, COST_PROFILE_FIXTURE);
  const reopened = makePgStore(runner);
  await reopened.init();
  return (await reopened.leseCall(created.id)).costProfile;
}

test("costProfile: pg-Roundtrip erhaelt den Wert", async () => {
  assert.equal(await pgCostProfileRoundtrip(), COST_PROFILE_FIXTURE);
});

test("costProfile: eine Altzeile ohne das Feld hydriert auf null", async () => {
  const { store } = await makePgTestStore();
  const pgCreated = store.createCall(newCall());
  assert.equal((await store.leseCall(pgCreated.id)).costProfile, null, "pg: nie gesetzt -> null");
});

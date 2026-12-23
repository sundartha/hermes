import { test, before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";

let makePgStore, BOOTSTRAP;

before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

async function makePgTestStore() {
  const db = await neuePglite();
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

async function pgObjectiveRoundtrip(value) {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.persistCall(created.id);
  await store.recordCallAssessment(created.id, { objectiveAchieved: value, result: null });
  const reopened = makePgStore(runner);
  await reopened.init();
  return (await reopened.leseCall(created.id)).objectiveAchieved;
}

const OBJECTIVE_ACHIEVED_CASES = [
  ["true", true],
  ["false", false],
  ["'unclear'", "unclear"],
  ["null", null],
];

for (const [label, value] of OBJECTIVE_ACHIEVED_CASES) {
  test(`objectiveAchieved=${label}: pg-Roundtrip erhaelt Typ+Wert`, async () => {
    const got = await pgObjectiveRoundtrip(value);
    assert.equal(typeof got, typeof value);
    assert.equal(got, value);
  });
}

const SHA256_HEX_LAENGE = 64;
const FIXTURE_FAKTEN = 2;
const OPENING_LINE_FIXTURE = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
const LOOKUP_QUERY_FIXTURE = "opening hours Grove Street Auto Repair Portland";

async function pgOpeningLookupRoundtrip() {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall({ openingLine: OPENING_LINE_FIXTURE }));
  const seq = await store.recordCallLookup(created.id, LOOKUP_QUERY_FIXTURE);
  await store.finishCallLookup(created.id, seq, { ok: true, factCount: FIXTURE_FAKTEN, dauerMs: 812 });
  await store.save();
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
  await store.save();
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

const EVIDENCE_FIXTURE = Object.freeze({
  traeger: "ai_token",
  reife: "vorlaeufig",
  betragMikroCents: 12_345,
  waehrung: "USD",
  quelle: "kv2_3_test",
  belegRef: "conv_abc123",
  versuche: 2,
  gemessenAt: "2026-08-31T10:00:00.000Z",
  abstandZumGespraechsendeS: 4,
  detail: { llm_price: 0.05, tier: "starter" },
  nachreifbar: false,
});

async function pgCostEvidenceRoundtrip() {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.recordCallCostEvidence({ callId: created.id, ...EVIDENCE_FIXTURE });
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  return reopened.callCostEvidence(created.id);
}

test("callCostEvidence: pg-Roundtrip erhaelt die Zeile", async () => {
  const [zeile] = await pgCostEvidenceRoundtrip();
  assert.ok(zeile, "Zeile vorhanden");
  for (const [feld, wert] of Object.entries(EVIDENCE_FIXTURE)) {
    if (feld === "detail") {
      assert.deepStrictEqual(zeile.detail, EVIDENCE_FIXTURE.detail);
      continue;
    }
    assert.equal(zeile[feld], wert, `Feld ${feld}`);
  }
});

test("callCostEvidence: NULL-Felder hydrieren auf null, nie auf undefined", async () => {
  const { store } = await makePgTestStore();
  const pgCreated = store.createCall(newCall());
  await store.recordCallCostEvidence({ callId: pgCreated.id, traeger: "ai_token", reife: "erwartet" });
  await store.save();
  const [pgZeile] = await store.callCostEvidence(pgCreated.id);
  for (const feld of [
    "betragMikroCents",
    "waehrung",
    "quelle",
    "belegRef",
    "gemessenAt",
    "abstandZumGespraechsendeS",
    "detail",
  ]) {
    assert.equal(pgZeile[feld], null, `pg: ${feld} ist null`);
  }
  assert.equal(pgZeile.nachreifbar, true, "pg: Default TRUE, nie null");
});

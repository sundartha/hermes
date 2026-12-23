import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";

const RETENTION_DAYS = 30;
const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();

const OLD = daysAgo(40);
const FRESH = daysAgo(1);

const MELDUNG_SAEEN_SQL =
  "INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ($1, $2, $3, $4, $5, $6)";

const { store, db } = await makePgTestStore();

async function leseAusDatenbank() {
  await store.drainFlushes();
  return leseBestand(await db.clone());
}

before(async () => {
  await saeeBestand(
    db,
    seedState({
      calls: [
        seedCall({
          id: "call_old_done",
          status: "completed",
          startedAt: OLD,
          endedAt: OLD,
          transcript: [{ role: "caller", text: "altes Transkript", at: OLD }],
        }),
        seedCall({ id: "call_fresh_done", status: "completed", startedAt: FRESH, endedAt: FRESH }),
        seedCall({ id: "call_old_active", status: "active", startedAt: OLD, endedAt: null }),
      ],
      actionItems: [
        {
          id: "ai_old_done",
          callId: "call_old_done",
          text: "erledigt",
          type: "todo",
          done: true,
          createdAt: OLD,
        },
        {
          id: "ai_old_open",
          callId: "call_old_done",
          text: "offen",
          type: "todo",
          done: false,
          createdAt: OLD,
        },
      ],
    }),
  );
  for (const meldung of [
    { id: "nt_old", title: "alt", body: "", callId: null, at: OLD },
    { id: "nt_fresh", title: "frisch", body: "", callId: null, at: FRESH },
  ]) {
    const { id, title, body, callId, at } = meldung;
    await db.query(MELDUNG_SAEEN_SQL, [id, BOOTSTRAP_TENANT_ID, title, body, callId, at]);
  }
  await store.init();
});

test("pruneOldData loescht nur Altes und Beendetes", async () => {
  const removed = await store.pruneOldData(RETENTION_DAYS);
  assert.deepEqual(removed, {
    calls: 1,
    notifications: 1,
    actionItems: 2,
    diagnosticTranscripts: 0,
    resultEvidence: 0,
  });

  const s = await leseAusDatenbank();
  const callIds = s.calls.map((c) => c.id);
  assert.ok(!callIds.includes("call_old_done"), "alter beendeter Call ist weg (samt Transkript)");
  assert.ok(callIds.includes("call_fresh_done"), "frischer beendeter Call bleibt");
  assert.ok(callIds.includes("call_old_active"), "aktiver Call bleibt trotz Alter");

  assert.deepEqual(
    s.notifications.map((n) => n.id),
    ["nt_fresh"],
  );

  const itemIds = s.actionItems.map((a) => a.id);
  assert.ok(!itemIds.includes("ai_old_done"), "erledigtes altes Item ist weg");
  assert.ok(!itemIds.includes("ai_old_open"), "offenes altes Item ist auch weg");
});

test("Loeschung ist persistiert (in der Datenbank)", async () => {
  const gespeichert = await leseAusDatenbank();
  assert.ok(!JSON.stringify(gespeichert).includes("altes Transkript"));
  assert.ok(gespeichert.calls.some((c) => c.id === "call_old_active"));
});

test("RETENTION_DAYS=0 schaltet die Retention ab", async () => {
  const countsBefore = (await leseAusDatenbank()).calls.length;
  assert.deepEqual(await store.pruneOldData(0), {
    calls: 0,
    notifications: 0,
    actionItems: 0,
    diagnosticTranscripts: 0,
    resultEvidence: 0,
  });
  assert.equal((await leseAusDatenbank()).calls.length, countsBefore);
});

test("6579: pruneOldData behaelt laufende Anrufe jeden Alters, beendete ohne Endezeit und den genau an der Grenze beendeten", async (t) => {
  const jetzt = Date.parse("2031-03-01T12:00:00.000Z");
  const grenzeMs = jetzt - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const genau = new Date(grenzeMs).toISOString();
  const davor = new Date(grenzeMs - 1).toISOString();
  await saeeBestand(db, {
    calls: [
      seedCall({ id: "call_grenze_laufend", status: "active", startedAt: davor, endedAt: davor }),
      seedCall({ id: "call_grenze_ohne_ende", status: "completed", startedAt: davor, endedAt: null }),
      seedCall({ id: "call_grenze_genau", status: "completed", startedAt: davor, endedAt: genau }),
      seedCall({ id: "call_grenze_davor", status: "completed", startedAt: davor, endedAt: davor }),
    ],
  });
  t.mock.timers.enable({ apis: ["Date"], now: jetzt });
  await store.pruneOldData(RETENTION_DAYS);
  t.mock.timers.reset();
  const { calls } = await leseAusDatenbank();
  const geblieben = calls.map((call) => call.id).filter((id) => id.startsWith("call_grenze_"));
  assert.deepEqual(geblieben, ["call_grenze_laufend", "call_grenze_ohne_ende", "call_grenze_genau"]);
});

test("8455: RETENTION_DAYS=0 behaelt auch alte Aktionspunkte, ob offen oder erledigt", async () => {
  await saeeBestand(db, {
    calls: [seedCall({ id: "call_fresh_bei_null", status: "completed", startedAt: FRESH, endedAt: FRESH })],
    actionItems: [
      {
        id: "ai_old_done_bei_null",
        callId: "call_fresh_bei_null",
        text: "erledigt, aber Aufbewahrung ist aus",
        type: "todo",
        done: true,
        createdAt: OLD,
      },
      {
        id: "ai_old_open_bei_null",
        callId: "call_fresh_bei_null",
        text: "offen, aber Aufbewahrung ist aus",
        type: "todo",
        done: false,
        createdAt: OLD,
      },
    ],
  });
  const entfernt = await store.pruneOldData(0);
  assert.equal(entfernt.actionItems, 0, "bei abgeschalteter Aufbewahrung darf kein Aktionspunkt geloescht werden");
  const itemIds = (await leseAusDatenbank()).actionItems.map((a) => a.id);
  assert.ok(itemIds.includes("ai_old_done_bei_null"), "der alte erledigte Aktionspunkt steht weiter in der Datenbank");
  assert.ok(itemIds.includes("ai_old_open_bei_null"), "der alte offene Aktionspunkt steht weiter in der Datenbank");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { andereInstanzSchreibtZuerst, lesenDesAnrufs } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_fsql_kunde";
const FREMD = "t_fsql_fremd";
const ZIEL = "+4915112349933";
const ISO = /^\d{4}-\d\d-\d\dT/;

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunden(db) {
  await neueInstanz(db);
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
  return neueInstanz(db);
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call;
}

async function zeile(db, tenantId, callId) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query(
    `SELECT summary_sms_sent_at, summary_mail_sent_at, not_placed_mail_sent_at, billed_at, inbox_entry_at,
            webhook_anchors, estimated_cost_cents,
            cost_truing_attempts, actual_cost_micro_cents, cost_trued_source, cost_trued_at, el_detector_counts
       FROM call WHERE id = $1`,
    [callId],
  );
  return rows[0];
}

test("FELDER-2: markInboxEntry schreibt nur fuer einen Anruf, der in den Posteingang gehoert, einmal", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  assert.equal(await a.markInboxEntry(call.id, false), null);
  assert.equal((await zeile(db, KUNDE, call.id)).inbox_entry_at, null);
  const ergebnis = await a.markInboxEntry(call.id, true);
  assert.equal((await zeile(db, KUNDE, call.id)).inbox_entry_at, ergebnis.inboxEntryAt);
  assert.match(ergebnis.inboxEntryAt, ISO);
});

test("FELDER-3: recordWebhookAnchors haengt neue Anker an, ohne Doppelte, und die Datenbank hat sie", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.recordWebhookAnchors(call.id, ["anker-1"]);
  await a.recordWebhookAnchors(call.id, ["anker-1", "anker-2"]);
  assert.deepEqual((await zeile(db, KUNDE, call.id)).webhook_anchors, ["anker-1", "anker-2"]);
  assert.deepEqual((await a.leseCall(call.id)).webhookAnchors, ["anker-1", "anker-2"]);
});

test("FELDER-6: recordElDetectorCounts steht in der Datenbank, und weder ein zweites noch ein anderes Schreiben aendert den ersten Wert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.recordElDetectorCounts(call.id, { elTags: 2, elB1: 1 });
  assert.deepEqual((await zeile(db, KUNDE, call.id)).el_detector_counts, { elTags: 2, elB1: 1 });
  await a.recordElDetectorCounts(call.id, { elTags: 9, elB1: 9 });
  assert.deepEqual((await zeile(db, KUNDE, call.id)).el_detector_counts, { elTags: 2, elB1: 1 }, "der erste Wert bleibt");
  const b = await neueInstanz(db);
  await b.recordFailureReason(call.id, "unreachable:probe");
  const { elDetectorCounts, failureReason } = await b.leseCall(call.id);
  assert.deepEqual({ elDetectorCounts, failureReason }, { elDetectorCounts: { elTags: 2, elB1: 1 }, failureReason: "unreachable:probe" });
});

test("FELDER-7: eine zweite Instanz sieht die Felder sofort, und Mandant Fremd sieht die Zeile nicht", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await setzeKontext(db, FREMD);
  const ergebnis = await a.markBilled(call.id);
  assert.equal(await zeile(db, FREMD, call.id), undefined);
  assert.equal((await b.attachActiveCall(call.id)).billedAt, ergebnis.billedAt);
});

test("FELDER-8: ein Schreibfehler wirft und laesst jedes Feld der Zeile leer", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await db.exec("ALTER TABLE call RENAME TO call_versteckt");
  await assert.rejects(a.markBilled(call.id));
  await assert.rejects(a.markInboxEntry(call.id, true));
  await assert.rejects(a.recordWebhookAnchors(call.id, ["anker-1"]));
  await assert.rejects(a.recordElDetectorCounts(call.id, { elTags: 1, elB1: 1 }));
  await db.exec("ALTER TABLE call_versteckt RENAME TO call");
  const danach = await a.leseCall(call.id);
  assert.deepEqual(
    [
      danach.summarySmsSentAt, danach.summaryMailSentAt, danach.notPlacedMailSentAt, danach.billedAt, danach.inboxEntryAt,
      danach.webhookAnchors, danach.elDetectorCounts,
    ].map((wert) => wert ?? null),
    [null, null, null, null, null, [], null],
  );
});

test("FELDER-9: ein unbekannter Anruf liefert wie bisher nichts und schreibt nichts", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  assert.equal(await a.markBilled("call_unbekannt"), null);
  assert.equal(await a.recordWebhookAnchors("call_unbekannt", ["x"]), null);
  assert.equal(await a.recordElDetectorCounts("call_unbekannt", { elTags: 1, elB1: 1 }), null);
});

test("FELDER-10: eine Instanz mit altem Stand ueberschreibt eine Marke einer anderen Instanz nicht", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await b.attachActiveCall(call.id);
  await a.markBilled(call.id);
  await a.markInboxEntry(call.id, true);
  const erste = await zeile(db, KUNDE, call.id);
  await b.markBilled(call.id);
  await b.markInboxEntry(call.id, true);
  assert.deepEqual(await zeile(db, KUNDE, call.id), erste);
});

test("Detektorzaehlung: speichert eine andere Instanz sie gerade fuer dasselbe Gespraech, gilt diese nicht als erste, und die Zaehlung der anderen bleibt", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const andere = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), {
    ...lesenDesAnrufs(call.id),
    schreibt: `UPDATE call SET el_detector_counts = '{"elTags": 2, "elB1": 1}' WHERE id = '${call.id}'`,
  });

  const alsErste = await a.recordElDetectorCounts(call.id, { elTags: 9, elB1: 9 });
  await andere.beheben();

  const { el_detector_counts: gespeichert } = await zeile(db, KUNDE, call.id);
  assert.deepEqual({ alsErste, gespeichert }, { alsErste: null, gespeichert: { elTags: 2, elB1: 1 } });
});

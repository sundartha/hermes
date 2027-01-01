import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_h7a_kunde";
const FREMD = "t_h7a_fremd";
const OHNE_MANDANTENZEILE = "t_h7a_ohne_mandantenzeile";
const ZIEL = "+4915112349977";
const ABSENDER = "+4930555000377";
const EINE_STUNDE_MS = 3_600_000;

steuereTestUhr({ art: "anhalten" });

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function zweiInstanzen() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  return { db, a, b };
}

const anruf = (store, tenantId = KUNDE) =>
  store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId, provider: "telnyx" });

async function angelegt(store, tenantId = KUNDE) {
  const call = anruf(store, tenantId);
  await store.persistCall(call.id);
  return call;
}

async function abfrageAufZeile(db, tenantId, id) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query("SELECT consult_polled_at_ms FROM call WHERE id = $1", [id]);
  return Number(rows[0].consult_polled_at_ms);
}

async function ohneLog(fn) {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

test("H7a-4: die Rueckfrage-Abfrage von A steht fuer B in consultPolledAtMs", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  steuereTestUhr({ art: "vorstellen", ms: EINE_STUNDE_MS });
  await a.noteConsultPoll(call.id);
  assert.equal((await b.leseCallUngebunden(call.id)).consultPolledAtMs, jetztMs(), "B liest den Zeitpunkt der Abfrage");
  assert.equal(await abfrageAufZeile(db, KUNDE, call.id), jetztMs(), "derselbe Zeitpunkt steht auf der Zeile");
});

test("H7a-5: ist der Anruf beim Notieren der Rueckfrage-Abfrage nicht lesbar, erfaehrt es der Aufrufer, und nichts ist notiert", async (t) => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  await ohneLog(() => assert.rejects(b.noteConsultPoll(call.id), { message: stoerung.meldung }));
  await stoerung.beheben();
  assert.equal(await abfrageAufZeile(db, KUNDE, call.id), 0);
});

test("H7a-7: scheitert das Notieren der Rueckfrage-Abfrage, erfaehrt es der Aufrufer, und der Anruf gilt nicht als abgefragt", async () => {
  const { db, a } = await zweiInstanzen();
  const call = await angelegt(a);
  await db.exec("ALTER TABLE call RENAME COLUMN consult_polled_at_ms TO consult_polled_at_ms_weg");
  await ohneLog(() => assert.rejects(a.noteConsultPoll(call.id)));
  await db.exec("ALTER TABLE call RENAME COLUMN consult_polled_at_ms_weg TO consult_polled_at_ms");
  assert.equal(await abfrageAufZeile(db, KUNDE, call.id), 0);
  assert.equal((await a.leseCall(call.id)).consultPolledAtMs, 0, "die abgelehnte Abfrage steht nicht im Anruf, nur die Datenbank zaehlt");
});

test("H7a-8: eine Rueckfrage-Abfrage zu einem unbekannten Anruf laesst einen vorhandenen Anruf unveraendert", async () => {
  const { db, a } = await zweiInstanzen();
  const vorhanden = await angelegt(a);
  await a.noteConsultPoll("call_unbekannt_h7a");
  assert.equal(await abfrageAufZeile(db, KUNDE, vorhanden.id), 0);
});

test("H7a-9: Anruf noch nicht in der Datenbank: wer auf das abgelehnte Anlegen wartet, bekommt dessen Fehler, und es bleibt keine Zeile", async () => {
  const { db, a } = await zweiInstanzen();
  const call = anruf(a, OHNE_MANDANTENZEILE);
  await assert.rejects(a.noteConsultPoll(call.id), "wer auf das abgelehnte Anlegen wartet, bekommt dessen Fehler");
  await assert.rejects(a.persistCall(call.id));
  await a.noteConsultPoll(call.id);
  await setzeKontext(db, OHNE_MANDANTENZEILE);
  const { rows } = await db.query("SELECT id FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(rows, []);
});

test("H7a-10: der naechste Schreibvorgang von A ueberschreibt die Rueckfrage-Abfrage, die B inzwischen notiert hat, nicht", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  await b.noteConsultPoll(call.id);
  await a.recordCallControlId(call.id, "cc_spaeter");
  assert.equal(await abfrageAufZeile(db, KUNDE, call.id), jetztMs());
});

test("H7a-11: die Rueckfrage-Abfrage eines Kunden beruehrt den Anruf eines anderen nicht", async () => {
  const { db, a } = await zweiInstanzen();
  const eigener = await angelegt(a, KUNDE);
  const fremder = await angelegt(a, FREMD);
  await a.noteConsultPoll(eigener.id);
  assert.equal(await abfrageAufZeile(db, FREMD, fremder.id), 0);
});

test("H7a-13: die Rueckfrage-Abfrage eines Anrufs laesst einen anderen Anruf desselben Kunden unberuehrt", async () => {
  const { db, a } = await zweiInstanzen();
  const abgefragt = await angelegt(a);
  const anderer = await angelegt(a);
  await a.noteConsultPoll(abgefragt.id);
  assert.equal(await abfrageAufZeile(db, KUNDE, anderer.id), 0);
});

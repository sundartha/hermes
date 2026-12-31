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

async function zeile(db, tenantId, id) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query(
    "SELECT no_speech_streak, consult_polled_at_ms FROM call WHERE id = $1",
    [id],
  );
  return {
    stille: Number(rows[0].no_speech_streak),
    abfrage: Number(rows[0].consult_polled_at_ms),
  };
}

const meldungen = [];

async function ohneLog(fn) {
  const original = console.error;
  meldungen.length = 0;
  console.error = (...teile) => meldungen.push(teile[0]);
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

test("H7a-1: Instanz B sieht den Stille-Zaehler von A und zaehlt dort weiter", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  assert.equal(await a.countNoSpeechTurn(call.id), 1);
  assert.equal(await a.countNoSpeechTurn(call.id), 2);
  assert.equal((await b.leseCallUngebunden(call.id)).noSpeechStreak, 2);
  assert.equal(await b.countNoSpeechTurn(call.id), 3);
  assert.equal((await zeile(db, KUNDE, call.id)).stille, 3);
  assert.equal(await a.countNoSpeechTurn(call.id), 4);
});

test("H7a-2: clearNoSpeechStreak auf B setzt den Zaehler von A in der Datenbank zurueck", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  await a.countNoSpeechTurn(call.id);
  await b.clearNoSpeechStreak(call.id);
  assert.equal((await zeile(db, KUNDE, call.id)).stille, 0);
  assert.equal(await a.countNoSpeechTurn(call.id), 1);
  await a.clearNoSpeechStreak(call.id);
  assert.equal((await a.leseCall(call.id)).noSpeechStreak, 0);
  assert.equal((await zeile(db, KUNDE, call.id)).stille, 0);
});

test("H7a-4: die Rueckfrage-Abfrage von A steht fuer B in consultPolledAtMs", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: EINE_STUNDE_MS });
  await a.noteConsultPoll(call.id);
  assert.equal((await b.leseCallUngebunden(call.id)).consultPolledAtMs, jetztMs(), "B liest den Zeitpunkt der Abfrage");
  assert.equal((await zeile(db, KUNDE, call.id)).abfrage, jetztMs(), "derselbe Zeitpunkt steht auf der Zeile");
});

test("H7a-5: ein Lesefehler beim Zaehlen wirft und zaehlt nichts, nie 0 oder 'nicht gefunden'", async (t) => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  await a.countNoSpeechTurn(call.id);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  await ohneLog(async () => {
    await assert.rejects(b.countNoSpeechTurn(call.id), { message: stoerung.meldung });
    await assert.rejects(b.clearNoSpeechStreak(call.id), { message: stoerung.meldung });
  });
  await stoerung.beheben();
  assert.deepEqual(await zeile(db, KUNDE, call.id), { stille: 1, abfrage: 0 });
});

test("H7a-6: scheitert der Schreibvorgang auf der Zeile, bleibt der Zaehler unveraendert und der Aufruf wirft", async () => {
  const { db, a } = await zweiInstanzen();
  const call = await angelegt(a);
  await a.countNoSpeechTurn(call.id);
  await db.exec("ALTER TABLE call RENAME COLUMN no_speech_streak TO no_speech_streak_weg");
  await ohneLog(() => assert.rejects(a.countNoSpeechTurn(call.id)));
  await db.exec("ALTER TABLE call RENAME COLUMN no_speech_streak_weg TO no_speech_streak");
  assert.equal((await a.leseCall(call.id)).noSpeechStreak, 1);
  assert.equal((await zeile(db, KUNDE, call.id)).stille, 1);
});

test("H7a-7: ein Fehler beim Notieren der Abfrage lehnt ab, der Speicher meldet eine feste Zeile ohne Inhalte und laesst die Abfrage ungesetzt", async () => {
  const { db, a } = await zweiInstanzen();
  const call = await angelegt(a);
  await db.exec("ALTER TABLE call RENAME COLUMN consult_polled_at_ms TO consult_polled_at_ms_weg");
  await ohneLog(() => assert.rejects(a.noteConsultPoll(call.id)));
  assert.deepEqual(meldungen, ["[pg] Schreiben zu einem Anruf fehlgeschlagen"], "den Fehlertext protokolliert der Ausloeser, nicht der Speicher");
  await db.exec("ALTER TABLE call RENAME COLUMN consult_polled_at_ms_weg TO consult_polled_at_ms");
  assert.equal((await zeile(db, KUNDE, call.id)).abfrage, 0);
  assert.equal((await a.leseCall(call.id)).consultPolledAtMs, 0, "die abgelehnte Abfrage steht nicht im Anruf, nur die Datenbank zaehlt");
});

test("H7a-8: zu einem unbekannten Anruf zaehlt niemand etwas, und die Zaehler eines vorhandenen Anrufs bleiben stehen", async () => {
  const { db, a } = await zweiInstanzen();
  const vorhanden = await angelegt(a);
  await a.countNoSpeechTurn(vorhanden.id);
  assert.equal(await a.countNoSpeechTurn("call_unbekannt_h7a"), 0);
  await a.noteConsultPoll("call_unbekannt_h7a");
  await a.clearNoSpeechStreak("call_unbekannt_h7a");
  assert.deepEqual(await zeile(db, KUNDE, vorhanden.id), { stille: 1, abfrage: 0 });
});

test("H7a-9: Anruf noch nicht in der Datenbank: kein Zaehler zaehlt, und das abgelehnte Anlegen hinterlaesst keine Zeile", async () => {
  const { db, a } = await zweiInstanzen();
  const call = anruf(a, OHNE_MANDANTENZEILE);
  await assert.rejects(a.countNoSpeechTurn(call.id), "wer auf das abgelehnte Anlegen wartet, bekommt dessen Fehler");
  await a.noteConsultPoll(call.id);
  await assert.rejects(a.persistCall(call.id));
  assert.equal(await a.countNoSpeechTurn(call.id), 0, "nach dem abgelehnten Anlegen zaehlt der Stille-Zaehler weiter nichts");
  await setzeKontext(db, OHNE_MANDANTENZEILE);
  const { rows } = await db.query("SELECT id FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(rows, []);
});

test("H7a-10: der naechste Schreibvorgang von A ueberschreibt die Zaehler, die B inzwischen gesetzt hat, nicht", async () => {
  const { db, a, b } = await zweiInstanzen();
  const call = await angelegt(a);
  await b.countNoSpeechTurn(call.id);
  await a.recordCallControlId(call.id, "cc_spaeter");
  const stand = await zeile(db, KUNDE, call.id);
  assert.equal(stand.stille, 1);
});

test("H7a-11: ein Zaehler eines Mandanten beruehrt den Anruf eines anderen nicht", async () => {
  const { db, a } = await zweiInstanzen();
  const eigener = await angelegt(a, KUNDE);
  const fremder = await angelegt(a, FREMD);
  await a.countNoSpeechTurn(eigener.id);
  assert.deepEqual(await zeile(db, FREMD, fremder.id), { stille: 0, abfrage: 0 });
  assert.equal((await a.leseCall(fremder.id)).noSpeechStreak, 0);
});

test("H7a-13: Stille, Zuruecksetzen und Rueckfrage-Abfrage eines Anrufs lassen einen anderen Anruf desselben Kunden unberuehrt", async () => {
  const { db, a } = await zweiInstanzen();
  const gezaehlt = await angelegt(a);
  const anderer = await angelegt(a);
  await a.countNoSpeechTurn(anderer.id);
  await a.countNoSpeechTurn(gezaehlt.id);
  assert.deepEqual(await zeile(db, KUNDE, anderer.id), { stille: 1, abfrage: 0 }, "nach dem Zaehlen");
  await a.clearNoSpeechStreak(gezaehlt.id);
  await a.noteConsultPoll(gezaehlt.id);
  assert.deepEqual(await zeile(db, KUNDE, anderer.id), { stille: 1, abfrage: 0 }, "nach Zuruecksetzen und Abfrage");
});

test("H7a-12: eine neue Zeile steht mit beiden Zaehlern auf 0", async () => {
  const { db, a } = await zweiInstanzen();
  const call = await angelegt(a);
  assert.deepEqual(await zeile(db, KUNDE, call.id), { stille: 0, abfrage: 0 });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_ergebnis_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const BESTAETIGT_UM = "2026-12-08T09:58:00.000Z";
const SPALTEN = `summary, objective_achieved, result, appointment_date, appointment_time, amount, currency,
  callee_confirmed_timezone, callee_confirmed_timezone_origin, callee_confirmed_timezone_at`;

const LEER = {
  summary: null,
  objective_achieved: null,
  result: null,
  appointment_date: null,
  appointment_time: null,
  amount: null,
  currency: null,
  callee_confirmed_timezone: null,
  callee_confirmed_timezone_origin: null,
  callee_confirmed_timezone_at: null,
};

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitAnruf() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346759", goal: "Termin vereinbaren", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT ${SPALTEN} FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

async function statusVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT status FROM call WHERE id = $1`, [callId]);
  return rows[0].status;
}

function rufe(store, name, ...argumente) {
  assert.equal(typeof store[name], "function", `der pg-Speicher hat den Schreiber ${name}`);
  return store[name](...argumente);
}

const SCHREIBER = [
  {
    name: "recordProviderCallResult",
    schreibe: (store, id) => rufe(store, "recordProviderCallResult", id, { summary: "[laughs] Termin steht.", objectiveAchieved: true }),
    erwartet: { summary: "Termin steht.", objective_achieved: "true" },
    eigenschaften: { summary: "Termin steht.", objectiveAchieved: true },
  },
  {
    name: "recordCallAssessment",
    schreibe: (store, id) => rufe(store, "recordCallAssessment", id, { objectiveAchieved: false, result: "Kein Termin frei." }),
    erwartet: { objective_achieved: "false", result: "Kein Termin frei." },
    eigenschaften: { objectiveAchieved: false, result: "Kein Termin frei." },
  },
  {
    name: "recordProviderCollectedFields",
    schreibe: (store, id) => rufe(store, "recordProviderCollectedFields", id, { appointmentDate: "2026-12-15", appointmentTime: "10:30", amount: "49.90", currency: "EUR" }),
    erwartet: { appointment_date: "2026-12-15", appointment_time: "10:30", amount: "49.90", currency: "EUR" },
    eigenschaften: { appointmentDate: "2026-12-15", appointmentTime: "10:30", amount: "49.90", currency: "EUR" },
  },
  {
    name: "recordCalleeConfirmedTimezone",
    schreibe: (store, id) => rufe(store, "recordCalleeConfirmedTimezone", id, { timezone: "Europe/Vienna", origin: "elevenlabs_data_collection", confirmedAt: BESTAETIGT_UM }),
    erwartet: { callee_confirmed_timezone: "Europe/Vienna", callee_confirmed_timezone_origin: "elevenlabs_data_collection", callee_confirmed_timezone_at: BESTAETIGT_UM },
    eigenschaften: { calleeConfirmedTimezone: "Europe/Vienna", calleeConfirmedTimezoneOrigin: "elevenlabs_data_collection", calleeConfirmedTimezoneAt: BESTAETIGT_UM },
  },
  {
    name: "setzeZusammenfassung",
    schreibe: (store, id) => rufe(store, "setzeZusammenfassung", id, "[leise] Termin steht."),
    erwartet: { summary: "[leise] Termin steht." },
    eigenschaften: { summary: "[leise] Termin steht." },
  },
];

const SPERRE_SQL = `CREATE FUNCTION ergebnis_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'ergebnis gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER ergebnis_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.summary IS DISTINCT FROM OLD.summary OR NEW.objective_achieved IS DISTINCT FROM OLD.objective_achieved
    OR NEW.result IS DISTINCT FROM OLD.result OR NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
    OR NEW.appointment_time IS DISTINCT FROM OLD.appointment_time OR NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.callee_confirmed_timezone IS DISTINCT FROM OLD.callee_confirmed_timezone
    OR NEW.callee_confirmed_timezone_origin IS DISTINCT FROM OLD.callee_confirmed_timezone_origin
    OR NEW.callee_confirmed_timezone_at IS DISTINCT FROM OLD.callee_confirmed_timezone_at)
  EXECUTE FUNCTION ergebnis_gesperrt()`;

for (const { name, schreibe, erwartet, eigenschaften } of SCHREIBER) {
  test(`6759 K1: ${name}: A schreibt, B hielt eine Kopie und speichert danach, die Zeile behaelt den Wert von A`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await schreibe(a, callId);
    await a.drainFlushes();
    await b.save();
    await b.drainFlushes();
    assert.deepEqual(await zeileVon(db, callId), { ...LEER, ...erwartet }, `das Speichern der Kopie von B ueberschreibt ${name} von A nicht`);
  });

  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs schreibt den Wert auf die Zeile`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await schreibe(b, callId);
    assert.deepEqual(await zeileVon(db, callId), { ...LEER, ...erwartet }, `${name} einer Instanz ohne Kopie steht danach auf der Zeile`);
  });

  test(`6759 K1: ${name}: nach dem Schreiben liest die schreibende Instanz den Wert am Anruf`, async () => {
    const { a, callId } = await mitAnruf();
    await schreibe(a, callId);
    const call = await a.leseCall(callId);
    for (const [eigenschaft, wert] of Object.entries(eigenschaften)) assert.equal(call[eigenschaft], wert);
  });

  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler und die Zeile bleibt leer`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    await assert.rejects(async () => schreibe(a, callId), /ergebnis gesperrt/, `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.deepEqual(await zeileVon(db, callId), LEER);
  });

  test(`6759 K6: ${name}: nach einem abgelehnten Schreiben endet der Anruf trotzdem`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    await assert.rejects(async () => schreibe(a, callId), /ergebnis gesperrt/, `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal(await statusVon(db, callId), "completed");
  });

  test(`6759 K1: ${name}: zu einer unbekannten Kennung aendert sich keine Zeile`, async () => {
    const { db, a, callId } = await mitAnruf();
    await schreibe(a, "call_6759_unbekannt");
    assert.deepEqual(await zeileVon(db, callId), LEER);
  });
}

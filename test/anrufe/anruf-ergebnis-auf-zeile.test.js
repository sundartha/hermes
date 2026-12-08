import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ergebnis_kunde";
const ANDERER = "t_ergebnis_anderer";
const ABSENDER = "+4930555006759";
const SPALTEN =
  "summary, objective_achieved, result, appointment_date, appointment_time, amount, currency, callee_confirmed_timezone, callee_confirmed_timezone_origin, callee_confirmed_timezone_at";
const BESTAETIGT_UM = "2026-12-08T10:00:00.000Z";
const ERGEBNIS = { outcome: "termin_vereinbart", details: "Dienstag 10 Uhr" };

const SPERRE_SQL = `CREATE OR REPLACE FUNCTION ergebnis_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.status = OLD.status AND (NEW.summary IS DISTINCT FROM OLD.summary OR NEW.objective_achieved IS DISTINCT FROM OLD.objective_achieved
    OR NEW.result IS DISTINCT FROM OLD.result OR NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
    OR NEW.callee_confirmed_timezone IS DISTINCT FROM OLD.callee_confirmed_timezone) THEN RAISE EXCEPTION 'ergebnis gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER ergebnis_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION ergebnis_gesperrt()`;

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
  for (const mandant of [KUNDE, ANDERER]) {
    await setzeKontext(db, mandant);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  }
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: "+4915112346700", goal: "Termin", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT ${SPALTEN} FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

const SCHREIBER = [
  {
    name: "recordProviderCallResult",
    schreibe: (store, id) => store.recordProviderCallResult(id, { summary: "Termin am Dienstag steht.", objectiveAchieved: true }),
    erwartet: { summary: "Termin am Dienstag steht.", objective_achieved: "true" },
    imAnruf: { summary: "Termin am Dienstag steht.", objectiveAchieved: true },
  },
  {
    name: "recordCallAssessment",
    schreibe: (store, id) => store.recordCallAssessment(id, { objectiveAchieved: false, result: ERGEBNIS }),
    erwartet: { objective_achieved: "false", result: ERGEBNIS },
    imAnruf: { objectiveAchieved: false, result: ERGEBNIS },
  },
  {
    name: "recordProviderCollectedFields",
    schreibe: (store, id) =>
      store.recordProviderCollectedFields(id, { appointmentDate: "2026-12-15", appointmentTime: "10:00", amount: "49.90", currency: "EUR" }),
    erwartet: { appointment_date: "2026-12-15", appointment_time: "10:00", amount: "49.90", currency: "EUR" },
    imAnruf: { appointmentDate: "2026-12-15", appointmentTime: "10:00", amount: "49.90", currency: "EUR" },
  },
  {
    name: "recordCalleeConfirmedTimezone",
    schreibe: (store, id) =>
      store.recordCalleeConfirmedTimezone(id, { timezone: "Europe/Berlin", origin: "elevenlabs_data_collection", confirmedAt: BESTAETIGT_UM }),
    erwartet: {
      callee_confirmed_timezone: "Europe/Berlin",
      callee_confirmed_timezone_origin: "elevenlabs_data_collection",
      callee_confirmed_timezone_at: BESTAETIGT_UM,
    },
    imAnruf: { calleeConfirmedTimezone: "Europe/Berlin", calleeConfirmedTimezoneOrigin: "elevenlabs_data_collection", calleeConfirmedTimezoneAt: BESTAETIGT_UM },
  },
];

const ausschnitt = (zeile, vorlage) => Object.fromEntries(Object.keys(vorlage).map((schluessel) => [schluessel, zeile[schluessel]]));

for (const { name, schreibe, erwartet, imAnruf } of SCHREIBER) {
  test(`6759 K1: ${name}: nach dem Abwarten des Schreibens steht der Wert auf der Zeile, ohne Speichern`, async () => {
    const { db, a, callId } = await mitAnruf();
    await schreibe(a, callId);
    assert.deepEqual(ausschnitt(await zeileVon(db, callId), erwartet), erwartet, `${name} muss den Wert bestaetigt auf die Zeile schreiben`);
  });

  test(`6759 K1: ${name}: A schreibt, B hielt eine Kopie und speichert, die Zeile behaelt den Wert von A`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await schreibe(a, callId);
    await a.drainFlushes();
    await b.save();
    await b.drainFlushes();
    assert.deepEqual(ausschnitt(await zeileVon(db, callId), erwartet), erwartet, "das Speichern von B darf den Wert von A nicht ueberschreiben");
  });

  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs schreibt den Wert auf die Zeile`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await schreibe(b, callId);
    assert.deepEqual(ausschnitt(await zeileVon(db, callId), erwartet), erwartet, "B muss ohne Kopie auf die Zeile schreiben");
  });

  test(`6759 K1: ${name}: B sieht den von A geschriebenen Wert ohne Neustart`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.leseCall(callId);
    await schreibe(a, callId);
    const gelesen = await b.leseCall(callId);
    assert.deepEqual(ausschnitt(gelesen, imAnruf), imAnruf, "B muss den Wert aus der Datenbank lesen");
  });

  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler und das Ende laeuft trotzdem`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    await assert.rejects(async () => schreibe(a, callId), /ergebnis gesperrt/, `${name} muss den Fehler der Datenbank an den Aufrufer geben`);
    await a.endCallRecord(callId, "completed");
    await a.drainFlushes();
    await setzeKontext(db, KUNDE);
    const { rows } = await db.query("SELECT status FROM call WHERE id = $1", [callId]);
    assert.equal(rows[0].status, "completed");
  });

  test(`6759 K6: ${name}: ein abgelehntes Schreiben wird beim naechsten Speichern nicht wiederholt`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    await Promise.resolve(schreibe(a, callId)).catch(() => undefined);
    await a.drainFlushes().catch(() => undefined);
    await db.exec("DROP TRIGGER ergebnis_gesperrt ON call");
    await a.save();
    await a.drainFlushes();
    const leer = Object.fromEntries(Object.keys(erwartet).map((schluessel) => [schluessel, null]));
    assert.deepEqual(ausschnitt(await zeileVon(db, callId), erwartet), leer, "ein abgelehnter Wert darf nicht aus einer Kopie nachgeschrieben werden");
  });
}

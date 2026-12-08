import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_h4_kunde";
const ANDERER = "t_6759_h4_anderer";
const SIP_KENNUNG = "otb_12345678";
const ABSENDER = "+4930555006759";
const SPALTEN = "call_control_id, el_call_control_id, elevenlabs_conversation_id, sip_call_id, cost_profile, from_actual_e164, from_source";

const runnerFuer = (db, mitschrift = []) => ({
  withClient: (fn) =>
    fn({
      query: (text, params) => {
        mitschrift.push(text);
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, mitschrift) {
  const store = makePgStore(runnerFuer(db, mitschrift));
  await store.init();
  return store;
}

async function mitAnruf(mitschrift) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  for (const mandant of [KUNDE, ANDERER]) {
    await setzeKontext(db, mandant);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  }
  const a = await neueInstanz(db, mitschrift);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: "+4915112346700", goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT ${SPALTEN} FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

const LEER = {
  call_control_id: null,
  el_call_control_id: null,
  elevenlabs_conversation_id: null,
  sip_call_id: null,
  cost_profile: null,
  from_actual_e164: null,
  from_source: null,
};

const SCHREIBER = [
  ["recordCallControlId", "call_control_id", (store, id) => store.recordCallControlId(id, "cc_6759"), "cc_6759"],
  ["recordElCallControlId", "el_call_control_id", (store, id) => store.recordElCallControlId(id, "cc_el_6759"), "cc_el_6759"],
  ["recordElevenlabsConversationId", "elevenlabs_conversation_id", (store, id) => store.recordElevenlabsConversationId(id, "conv_6759"), "conv_6759"],
  ["recordSipCallId", "sip_call_id", (store, id) => store.recordSipCallId(id, SIP_KENNUNG), SIP_KENNUNG],
  ["recordCostProfile", "cost_profile", (store, id) => store.recordCostProfile(id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI), KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI],
  ["recordActualSender", "from_actual_e164", (store, id) => store.recordActualSender(id, { e164: ABSENDER, source: "provider_measured" }), ABSENDER],
];

for (const [name, spalte, schreibe, wert] of SCHREIBER) {
  test(`6759 K1: ${name}: A schreibt die Kennung, B hielt eine Kopie und speichert, die Zeile behaelt sie`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await schreibe(a, callId);
    await b.save();
    await b.drainFlushes();
    assert.equal((await zeileVon(db, callId))[spalte], wert);
  });

  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs schreibt die Kennung auf die Zeile`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await schreibe(b, callId);
    assert.equal((await zeileVon(db, callId))[spalte], wert);
  });

  test(`6759 K1: ${name}: die schreibende Instanz sieht die Kennung danach im eigenen Anruf`, async () => {
    const { a, callId } = await mitAnruf();
    await schreibe(a, callId);
    const eigenschaft = { call_control_id: "callControlId", el_call_control_id: "elCallControlId", elevenlabs_conversation_id: "elevenlabsConversationId", sip_call_id: "sipCallId", cost_profile: "costProfile", from_actual_e164: "fromActualE164" }[spalte];
    assert.equal(a.getCall(callId)[eigenschaft], wert);
  });
}

test("6759 K1: recordActualSender schreibt Absender und Quelle gemeinsam", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.recordActualSender(callId, { e164: ABSENDER, source: "provider_measured" });
  const zeile = await zeileVon(db, callId);
  assert.deepEqual([zeile.from_actual_e164, zeile.from_source], [ABSENDER, "provider_measured"]);
});

test("6759 K1: die erste Kennung gilt, eine zweite von einer Instanz mit veralteter Kopie aendert die Zeile nicht", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.leseCall(callId);
  await a.recordCallControlId(callId, "cc_erste");
  await b.recordCallControlId(callId, "cc_zweite");
  assert.equal((await zeileVon(db, callId)).call_control_id, "cc_erste");
  assert.equal(b.getCall(callId).callControlId, "cc_erste");
});

test("6759 K1: eine SIP-Kennung, die keine des Anbieters ist, bleibt ausserhalb der Zeile, auch wenn danach eine gueltige kommt", async () => {
  const mitschrift = [];
  const { db, a, callId } = await mitAnruf(mitschrift);
  mitschrift.length = 0;
  await a.recordSipCallId(callId, "SCL_keine_otb_kennung");
  assert.deepEqual(mitschrift, []);
  assert.equal((await zeileVon(db, callId)).sip_call_id, null);
  const b = await neueInstanz(db);
  await b.recordSipCallId(callId, SIP_KENNUNG);
  assert.equal((await zeileVon(db, callId)).sip_call_id, SIP_KENNUNG);
  assert.equal(a.getCall(callId).sipCallId ?? null, null);
});

test("6759 K1: ohne Kennung fasst der Speicher die Datenbank nicht an", async () => {
  const mitschrift = [];
  const { db, a, callId } = await mitAnruf(mitschrift);
  mitschrift.length = 0;
  await a.recordCallControlId(callId, null);
  await a.recordElCallControlId(callId, "");
  assert.deepEqual(mitschrift, []);
  assert.deepEqual(await zeileVon(db, callId), LEER);
});

test("6759 K1: fehlt die Zeile, passiert nichts", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.recordCallControlId("call_unbekannt", "cc_1");
  assert.deepEqual(await zeileVon(db, callId), LEER);
});

test("6759: zeigt der Anrufschluessel auf einen anderen Mandanten, bleibt die Zeile unveraendert", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await db.query("UPDATE anruf_schluessel SET tenant_id = $2 WHERE call_id = $1", [callId, ANDERER]);
  await b.recordCallControlId(callId, "cc_fremd");
  assert.equal((await zeileVon(db, callId)).call_control_id, null);
  assert.equal(a.getCall(callId).callControlId ?? null, null);
});

const SPERRE_SQL = `CREATE FUNCTION kennung_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'kennung gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER kennung_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.call_control_id IS DISTINCT FROM OLD.call_control_id OR NEW.el_call_control_id IS DISTINCT FROM OLD.el_call_control_id
    OR NEW.elevenlabs_conversation_id IS DISTINCT FROM OLD.elevenlabs_conversation_id OR NEW.sip_call_id IS DISTINCT FROM OLD.sip_call_id
    OR NEW.cost_profile IS DISTINCT FROM OLD.cost_profile OR NEW.from_actual_e164 IS DISTINCT FROM OLD.from_actual_e164)
  EXECUTE FUNCTION kennung_gesperrt()`;

for (const [name, , schreibe] of SCHREIBER) {
  test(`6759 K6: ${name}: lehnt die Datenbank die Kennung ab, bekommt der Aufrufer den Fehler`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    await assert.rejects(async () => schreibe(a, callId), /kennung gesperrt/);
    assert.deepEqual(await zeileVon(db, callId), LEER);
  });
}

test("6759: die Kennung wird unter dem Mandanten des Anrufs und mit Fristen fuer Anweisung und Zeilensperre geschrieben", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(`CREATE TABLE kennung_probe (anweisung text, sperre text, mandant text);
    CREATE FUNCTION kennung_beobachten() RETURNS trigger AS $$ BEGIN
    INSERT INTO kennung_probe VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('app.current_tenant'));
    RETURN NEW; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER kennung_beobachten BEFORE UPDATE ON call FOR EACH ROW
    WHEN (NEW.call_control_id IS DISTINCT FROM OLD.call_control_id) EXECUTE FUNCTION kennung_beobachten()`);
  await setzeKontext(db, ANDERER);
  await a.recordCallControlId(callId, "cc_probe");
  await db.query("ROLLBACK");
  const { rows } = await db.query("SELECT anweisung, sperre, mandant FROM kennung_probe");
  assert.deepEqual(rows, [{ anweisung: "5s", sperre: "5s", mandant: KUNDE }]);
});

test("6759: zeigt der Anrufschluessel auf einen anderen Mandanten, bleibt die Zeile ohne Ergebnis", async () => {
  const { db, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await db.query("UPDATE anruf_schluessel SET tenant_id = $2 WHERE call_id = $1", [callId, ANDERER]);
  await b.recordProviderCallResult(callId, { summary: "fremd", objectiveAchieved: true });
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT summary, objective_achieved FROM call WHERE id = $1", [callId]);
  assert.deepEqual(rows, [{ summary: null, objective_achieved: null }]);
});

test("6759: fehlt die Zeile, bleibt die Bewertung aller Anrufe leer", async () => {
  const { db, a } = await mitAnruf();
  await a.recordCallAssessment("call_unbekannt", { objectiveAchieved: true, result: { outcome: "termin_vereinbart" } });
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT objective_achieved, result FROM call");
  assert.deepEqual(rows, [{ objective_achieved: null, result: null }]);
});

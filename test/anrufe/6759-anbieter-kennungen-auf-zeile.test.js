import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_h4_kunde";
const ANDERER = "t_6759_h4_anderer";
const SIP_KENNUNG = "otb_12345678";
const ABSENDER = "+4930555006759";
const SPALTEN = "call_control_id, el_call_control_id, elevenlabs_conversation_id, sip_call_id, cost_profile, from_actual_e164, from_source";

const db = await testdatenbankAlsRolleOhneSuperuser();

const runner = {
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
};

const setzeKontext = (tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz() {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

await neueInstanz();
for (const mandant of [KUNDE, ANDERER]) {
  await setzeKontext(mandant);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
}

async function mitAnruf() {
  const a = await neueInstanz();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: "+4915112346700", goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { a, callId: call.id };
}

async function zeileVon(callId) {
  await setzeKontext(KUNDE);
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
  { name: "recordCallControlId", spalte: "call_control_id", feld: "callControlId", schreibe: (store, id) => store.recordCallControlId(id, "cc_6759"), wert: "cc_6759" },
  { name: "recordElCallControlId", spalte: "el_call_control_id", feld: "elCallControlId", schreibe: (store, id) => store.recordElCallControlId(id, "cc_el_6759"), wert: "cc_el_6759" },
  { name: "recordElevenlabsConversationId", spalte: "elevenlabs_conversation_id", feld: "elevenlabsConversationId", schreibe: (store, id) => store.recordElevenlabsConversationId(id, "conv_6759"), wert: "conv_6759" },
  { name: "recordSipCallId", spalte: "sip_call_id", feld: "sipCallId", schreibe: (store, id) => store.recordSipCallId(id, SIP_KENNUNG), wert: SIP_KENNUNG },
  { name: "recordCostProfile", spalte: "cost_profile", feld: "costProfile", schreibe: (store, id) => store.recordCostProfile(id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI), wert: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI },
  { name: "recordActualSender", spalte: "from_actual_e164", feld: "fromActualE164", schreibe: (store, id) => store.recordActualSender(id, { e164: ABSENDER, source: "provider_measured" }), wert: ABSENDER },
];

for (const { name, spalte, feld, schreibe, wert } of SCHREIBER) {
  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs schreibt die Kennung auf die Zeile und liest sie danach am Anruf`, async () => {
    const { callId } = await mitAnruf();
    const b = await neueInstanz();
    await schreibe(b, callId);
    assert.equal((await zeileVon(callId))[spalte], wert);
    assert.equal((await b.leseCall(callId))[feld], wert);
  });
}

test("6759 K1: recordActualSender schreibt Absender und Quelle gemeinsam", async () => {
  const { a, callId } = await mitAnruf();
  await a.recordActualSender(callId, { e164: ABSENDER, source: "provider_measured" });
  const zeile = await zeileVon(callId);
  assert.deepEqual([zeile.from_actual_e164, zeile.from_source], [ABSENDER, "provider_measured"]);
});

test("6759 K1: schreibt eine zweite Instanz mit aelterem Stand eine andere Kennung, behaelt der Anruf die erste", async () => {
  const { a, callId } = await mitAnruf();
  const b = await neueInstanz();
  await b.leseCall(callId);
  await a.recordCallControlId(callId, "cc_erste");
  await b.recordCallControlId(callId, "cc_zweite");
  assert.equal((await zeileVon(callId)).call_control_id, "cc_erste");
  assert.equal((await b.leseCall(callId)).callControlId, "cc_erste");
});

test("6759 K1: eine SIP-Kennung, die keine des Anbieters ist, kommt nicht auf die Zeile, eine gueltige danach schon", async () => {
  const { a, callId } = await mitAnruf();
  await a.recordSipCallId(callId, "SCL_keine_otb_kennung");
  assert.deepEqual(await zeileVon(callId), LEER);
  const b = await neueInstanz();
  await b.recordSipCallId(callId, SIP_KENNUNG);
  assert.equal((await zeileVon(callId)).sip_call_id, SIP_KENNUNG);
  assert.equal((await a.leseCall(callId)).sipCallId, SIP_KENNUNG);
});

test("6759 K1: eine fehlende oder leere Kennung laesst die gespeicherten Kennungen stehen", async () => {
  const { a, callId } = await mitAnruf();
  await a.recordCallControlId(callId, "cc_gespeichert");
  await a.recordCallControlId(callId, null);
  await a.recordElCallControlId(callId, "");
  assert.deepEqual(await zeileVon(callId), { ...LEER, call_control_id: "cc_gespeichert" });
});

const SPERRE_SQL = `CREATE FUNCTION kennung_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'kennung gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER kennung_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.call_control_id IS DISTINCT FROM OLD.call_control_id OR NEW.el_call_control_id IS DISTINCT FROM OLD.el_call_control_id
    OR NEW.elevenlabs_conversation_id IS DISTINCT FROM OLD.elevenlabs_conversation_id OR NEW.sip_call_id IS DISTINCT FROM OLD.sip_call_id
    OR NEW.cost_profile IS DISTINCT FROM OLD.cost_profile OR NEW.from_actual_e164 IS DISTINCT FROM OLD.from_actual_e164)
  EXECUTE FUNCTION kennung_gesperrt()`;

for (const { name, schreibe } of SCHREIBER) {
  test(`6759 K6: ${name}: lehnt die Datenbank die Kennung ab, bekommt der Aufrufer den Fehler`, async (t) => {
    const { a, callId } = await mitAnruf();
    await db.exec(SPERRE_SQL);
    t.after(() => db.exec("DROP FUNCTION kennung_gesperrt() CASCADE"));
    await assert.rejects(async () => schreibe(a, callId), /kennung gesperrt/);
    assert.deepEqual(await zeileVon(callId), LEER);
  });
}

test("6759: die Kennung wird unter dem Mandanten des Anrufs geschrieben, auch wenn die Verbindung zuletzt fuer einen anderen lief", async () => {
  const { a, callId } = await mitAnruf();
  await setzeKontext(ANDERER);
  await a.recordCallControlId(callId, "cc_probe");
  await db.query("ROLLBACK");
  assert.equal((await zeileVon(callId)).call_control_id, "cc_probe");
});

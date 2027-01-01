import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { legeMandantAn, makePgStore, makePgTestStore, setzeZusammenfassung } from "../pg-helpers.js";

const MANDANT = "t_6759_h5_speichern";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ZEILE_SQL = `SELECT status, twilio_sid, answered_at, ended_at, assistant_id, telnyx_conversation_id,
  answered_unclear_reason, bridged_at, summary, call_control_id, el_call_control_id,
  elevenlabs_conversation_id, sip_call_id, el_fallback_at, from_actual_e164, from_source, lookup_log FROM call WHERE id = $1`;

const KOPIE_AENDERUNG = Object.freeze({
  twilioSid: "CA-nur-in-der-kopie",
  answeredAt: "2026-12-10T08:01:00.000Z",
  assistantId: "assistent-nur-in-der-kopie",
  telnyxConversationId: "konversation-nur-in-der-kopie",
  answeredUnclearReason: "grund-nur-in-der-kopie",
  bridgedAt: "2026-12-10T08:02:00.000Z",
  callControlId: "cc-nur-in-der-kopie",
  elCallControlId: "cc-el-nur-in-der-kopie",
  elevenlabsConversationId: "conv-nur-in-der-kopie",
  sipCallId: "otb_nur_in_der_kopie",
  elFallbackAt: "2026-12-10T08:03:00.000Z",
  fromActualE164: "+4930555026760",
  fromSource: "provider_measured",
  lookupLog: [{ seq: 0, query: "nur in der Kopie", dauerMs: null, ok: null, factCount: null }],
});

async function instanzAuf(runner) {
  const instanz = makePgStore(runner);
  await instanz.init();
  return instanz;
}

async function legeAnrufAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555026759", to: "+4915112366759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await store.persistCall(call.id);
  return call.id;
}

async function zeileLesen(db, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return (await db.query(ZEILE_SQL, [callId])).rows[0] ?? null;
}

async function speichern(store, callId) {
  await store.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
}

function aendereKopie(kopie) {
  Object.assign(kopie, KOPIE_AENDERUNG);
}

async function mitEigenemAnruf() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const a = await instanzAuf(runner);
  await a.ensureTenant(MANDANT);
  const callId = await legeAnrufAn(a);
  return { a, db, runner, callId };
}

test("Speichern H5-1: aendert eine Instanz ihren eigenen Anruf nur in der Kopie, laesst ihr naechstes Schreiben am selben Anruf diese Felder der Zeile unveraendert", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  const vorher = await zeileLesen(db, callId);
  aendereKopie(await a.leseCall(callId));

  await speichern(a, callId);

  assert.deepEqual(await zeileLesen(db, callId), vorher, "das naechste Schreiben schreibt nur seinen eigenen Wert: die Aenderung der Kopie erreicht die Datenbank nicht");
});

test("Speichern H5-3: B hat den Anruf von A gelesen und aendert ihre Kopie; nach dem Ende durch A setzt das naechste Schreiben von B nichts zurueck", async () => {
  const { a, db, runner, callId } = await mitEigenemAnruf();
  const b = await instanzAuf(runner);
  const kopieVonB = await b.leseCall(callId);
  assert.equal(kopieVonB?.id, callId, "B hat den Anruf von A gelesen");
  await setzeZusammenfassung(db, { tenantId: MANDANT, callId, summary: "Termin am Freitag bestaetigt" });
  await a.endCallRecord(callId, "completed");
  const nachEnde = await zeileLesen(db, callId);
  assert.equal(nachEnde.status, "completed");
  aendereKopie(kopieVonB);

  await speichern(b, callId);

  assert.deepEqual(await zeileLesen(db, callId), nachEnde, "das naechste Schreiben von B schreibt den gelesenen Anruf nicht zurueck: Status, Ende, Zusammenfassung und Kennungen bleiben wie von A geschrieben");
});

test("Speichern H5-4: fehlt die Zeile eines eigenen Anrufs beim bestaetigten Schreiben, ist er hier nicht mehr bewacht und das naechste Schreiben legt ihn nicht wieder an", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  assert.equal(a.anrufHierBewacht(callId), true, "der eigene Anruf ist nach dem Anlegen bewacht");
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query("DELETE FROM call WHERE id = $1", [callId]);

  assert.equal(await a.recordProviderCollectedFields(callId, { amount: "49.90" }), null);

  assert.equal(a.anrufHierBewacht(callId), false, "ein Schreiben, das die Zeile eines bestaetigt angelegten Anrufs fehlend findet, loest die Bewachung sofort");
  await speichern(a, callId);
  assert.equal(await zeileLesen(db, callId), null, "das naechste Schreiben legt die fehlende Anrufzeile nicht wieder an");
});

const ANLEGEN_GESPERRT = /anlegen gesperrt/;
const ANLEGEN_SPERREN_SQL = `CREATE FUNCTION anlegen_gesperrt_h5() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'anlegen gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anlegen_gesperrt_h5 BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anlegen_gesperrt_h5()`;
const ZEILE_LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const FREMDES_ENDE_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
const FREMDES_ENDE_AT = "2026-12-10T08:05:00.000Z";
const AUFLEGE_KENNUNG = "cc-h5-kennung";
const ANBIETER_ERGEBNIS = Object.freeze({ amount: "49.90" });

async function zeileLoeschen(db, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query(ZEILE_LOESCHEN_SQL, [callId]);
}

test("Speichern H5-5: ein Schreiber aus anrufe.js findet die Zeile eines bestaetigt angelegten eigenen Anrufs fehlend: kein Fehler, der Anruf ist nicht mehr bewacht und das naechste Schreiben legt die Zeile nicht wieder an", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await zeileLoeschen(db, callId);

  await a.markAnswered(callId);

  assert.equal(a.anrufHierBewacht(callId), false, "der Anruf ist nach dem Schreiben auf die fehlende Zeile nicht mehr bewacht");
  await speichern(a, callId);
  assert.equal(await zeileLesen(db, callId), null, "das naechste Schreiben legt die fehlende Anrufzeile nicht wieder an");
});

test("Speichern H5-6: die Zeile ist da, aber das Ende trifft sie nicht, weil eine andere Instanz den Anruf schon beendet hat: die Zeile ist unveraendert", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query(FREMDES_ENDE_SQL, [callId, FREMDES_ENDE_AT]);
  const vorher = await zeileLesen(db, callId);

  await a.endCallRecord(callId, "failed");

  assert.deepEqual(await zeileLesen(db, callId), vorher, "die von der anderen Instanz beendete Zeile bleibt unveraendert");
});

test("Speichern H5-7: ist das Anlegen gescheitert, legen Schreiber aus anrufe.js, das Anbieter-Ergebnis und die Kennung keine Zeile an", async () => {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const a = await instanzAuf(runner);
  await a.ensureTenant(MANDANT);
  await db.exec(ANLEGEN_SPERREN_SQL);
  const call = a.createCall({ direction: "outbound", from: "+4930555026759", to: "+4915112366759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await Promise.allSettled([a.schreibvorgaengeAbwarten()]);

  await a.markAnswered(call.id);
  await a.recordProviderCollectedFields(call.id, ANBIETER_ERGEBNIS);
  await a.recordCallControlId(call.id, AUFLEGE_KENNUNG);

  await assert.rejects(a.persistCall(call.id), ANLEGEN_GESPERRT);
  await speichern(a, call.id);
  assert.equal(await zeileLesen(db, call.id), null, "es entsteht keine Anrufzeile");
});

test("Speichern H5-8: die Auflege-Kennung steht am Anruf, und dieselbe Kennung ein zweites Mal laesst ihn bewacht", async () => {
  const { a, callId } = await mitEigenemAnruf();
  await a.recordCallControlId(callId, AUFLEGE_KENNUNG);
  assert.equal((await a.leseCall(callId))?.callControlId, AUFLEGE_KENNUNG);

  await a.recordCallControlId(callId, AUFLEGE_KENNUNG);
  assert.equal(a.anrufHierBewacht(callId), true);
});

test("Speichern H5-8: fehlt die Zeile des Anrufs beim Speichern der Auflege-Kennung, ist er hier nicht mehr bewacht", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await zeileLoeschen(db, callId);
  await a.recordCallControlId(callId, AUFLEGE_KENNUNG);
  assert.equal(a.anrufHierBewacht(callId), false);
});

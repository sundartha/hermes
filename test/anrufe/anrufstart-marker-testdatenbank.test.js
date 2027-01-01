import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_marker_kunde";
const ERSTER_ZEITPUNKT = "2026-11-17T10:00:00.000Z";
const ZWEITER_ZEITPUNKT = "2026-11-17T10:05:00.000Z";
const NUMMERN = { von: "+4930555000401", an: "+4915112340011" };
const LEITUNG = "leitung_marker";

async function laufenderAnruf() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const { id } = store.createCall({ direction: "outbound", from: NUMMERN.von, to: NUMMERN.an, goal: "Test", tenantId: MANDANT });
  await store.persistCall(id);
  const beauftrage = () =>
    store.anrufstartMarker.vermerkeAuftrag({ callId: id, tenantId: MANDANT, ...NUMMERN, inhaltVonIso: ERSTER_ZEITPUNKT, jetztIso: ERSTER_ZEITPUNKT });
  const meldeLeitung = async () => (await store.anrufstartMarker.ordneLeitungZu({ leitung: LEITUNG, ...NUMMERN })).callId;
  return { store, db, id, beauftrage, meldeLeitung };
}

test("Anrufstart-Marker (Postgres): der erste Eintrag gilt, jeder weitere meldet false und aendert nichts", async () => {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const call = store.createCall({ direction: "outbound", from: "+4930555000401", to: "+4915112340011", goal: "Test", tenantId: MANDANT });
  await store.persistCall(call.id);
  const marker = store.anrufstartMarker;

  assert.equal(await marker.lies(call.id), null);
  assert.equal(await marker.setze({ callId: call.id, tenantId: MANDANT, jetztIso: ERSTER_ZEITPUNKT }), true);
  assert.equal(await marker.setze({ callId: call.id, tenantId: MANDANT, jetztIso: ZWEITER_ZEITPUNKT }), false);
  assert.equal(await marker.lies(call.id), ERSTER_ZEITPUNKT);
  assert.equal(await marker.lies("call-ohne-marker"), null);

  const { rows } = await db.query("SELECT call_id, tenant_id FROM anrufstart_marker");
  assert.deepEqual(rows, [{ call_id: call.id, tenant_id: MANDANT }]);
});

test("Lässt sich eine gemeldete Leitung nicht am Anruf speichern, holt die wiederholte Meldung von Telnyx das nach", async (t) => {
  const { store, db, id, beauftrage, meldeLeitung } = await laufenderAnruf();
  assert.equal(await beauftrage(), true, "Vorbedingung: der Auftrag ist vermerkt");
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "UPDATE", wenn: "NEW.call_control_id IS DISTINCT FROM OLD.call_control_id" });
  await assert.rejects(meldeLeitung(), { message: stoerung.meldung });
  await stoerung.beheben();

  assert.equal(await meldeLeitung(), id);

  assert.equal((await store.leseCallAusDatenbank(id)).callControlId, LEITUNG);
});

test("Ist ein Anruf schon beendet, wenn ElevenLabs beauftragt werden soll, entfällt der Auftrag, und eine später gemeldete Leitung mit denselben Nummern gehört nicht zu ihm", async () => {
  const { store, id, beauftrage, meldeLeitung } = await laufenderAnruf();
  await store.endCallRecord(id, "cancelled");

  assert.equal(await beauftrage(), false);

  assert.equal(await meldeLeitung(), null);
});

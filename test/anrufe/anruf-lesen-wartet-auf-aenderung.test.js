import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { ANRUFZEILE_LESEN_SQL, alsKunde, datenbankMitKunde, gegenproben, gespeicherterAnruf, instanzAuf, schranke } from "../helpers/anruf-lesen-speicher.js";

const KUNDE = "t_7859_aenderung";
const GEGENPROBEN = 20;
const GRUND = "besetzt";
const KONVERSATION = "conv_7859_zweite_aenderung";

const ZEILE_SICHERN_SQL = "SELECT row_to_json(c) AS zeile FROM call c WHERE id = $1";
const ZEILE_LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const ZEILE_EINSETZEN_SQL = "INSERT INTO call SELECT * FROM json_populate_record(NULL::call, $1::json)";

function halteUndBeobachte(passt) {
  const gehalten = schranke(passt);
  const fruehGelesen = [];
  const vorAnweisung = async (text) => {
    if (text === ANRUFZEILE_LESEN_SQL && !gehalten.zustand.offen) fruehGelesen.push(text);
    await gehalten.pruefe(text);
  };
  return { gehalten, fruehGelesen, vorAnweisung };
}

async function lesenNachGehaltenerAenderung(t, { db, store }, { callId, gehalten }) {
  await warteBis(t, { quellen: [gehalten.halteliste] }, () => gehalten.zustand.gehalten > 0);
  const lesen = store.leseCallUngebunden(callId);
  await gegenproben(db, GEGENPROBEN);
  gehalten.oeffnen();
  return lesen;
}

test("Aenderung K5: laeuft eine Aenderung der Anrufzeile noch, liest leseCallUngebunden erst nach ihr und liefert den neuen failureReason", async (t) => {
  const db = await datenbankMitKunde(KUNDE);
  const instanz = await instanzAuf(db);
  const callId = await gespeicherterAnruf(instanz.store, KUNDE);
  const { gehalten, fruehGelesen, vorAnweisung } = halteUndBeobachte((text) => text.startsWith("UPDATE call SET failure_reason"));
  instanz.verbindung.vorAnweisung = vorAnweisung;
  const aendern = instanz.store.recordFailureReason(callId, GRUND);
  const gelesen = await lesenNachGehaltenerAenderung(t, { db, ...instanz }, { callId, gehalten });
  await aendern;
  assert.deepEqual(fruehGelesen, [], "die Anrufzeile wird erst gelesen, wenn die laufende Aenderung fertig ist");
  assert.equal(gelesen?.failureReason, GRUND);
});

test("Aenderung K6: ist die erste von zwei Aenderungen fertig und die zweite laeuft noch, liefert leseCallUngebunden den Wert der zweiten", async (t) => {
  const db = await datenbankMitKunde(KUNDE);
  const instanz = await instanzAuf(db);
  const callId = await gespeicherterAnruf(instanz.store, KUNDE);
  const { gehalten, fruehGelesen, vorAnweisung } = halteUndBeobachte((text) => text.startsWith("UPDATE call SET elevenlabs_conversation_id"));
  instanz.verbindung.vorAnweisung = vorAnweisung;
  const erste = instanz.store.recordFailureReason(callId, GRUND);
  const zweite = instanz.store.recordElevenlabsConversationId(callId, KONVERSATION);
  await erste;
  const gelesen = await lesenNachGehaltenerAenderung(t, { db, ...instanz }, { callId, gehalten });
  await zweite;
  assert.deepEqual(fruehGelesen, [], "die Anrufzeile wird erst gelesen, wenn auch die zweite Aenderung fertig ist");
  assert.equal(gelesen?.elevenlabsConversationId, KONVERSATION);
  assert.equal(gelesen?.failureReason, GRUND);
});

test("Aenderung K7: fand eine Ergebnis-Aenderung die Zeile eines eigenen Anrufs nicht und steht sie danach wieder in der Datenbank, liefern leseCall und getCall den Anruf", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await alsKunde(db, KUNDE);
  const [{ zeile }] = (await db.query(ZEILE_SICHERN_SQL, [callId])).rows;
  await db.query(ZEILE_LOESCHEN_SQL, [callId]);
  assert.equal(await store.recordProviderCallResult(callId, { summary: "Termin vereinbart", objectiveAchieved: true }), null);
  await alsKunde(db, KUNDE);
  await db.query(ZEILE_EINSETZEN_SQL, [JSON.stringify(zeile)]);
  const gelesen = await store.leseCall(callId);
  assert.equal(gelesen?.id, callId, "leseCall liefert den wieder eingesetzten Anruf aus der Datenbank");
  assert.equal(gelesen.status, "active");
  assert.equal(store.getCall(callId)?.id, callId);
});

test("Aenderung K8: leseCall eines aktiven eigenen Anrufs laesst ihn bewacht, nach dem Beenden in der Datenbank ist er nach dem naechsten leseCall nicht mehr bewacht", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  assert.equal((await store.leseCall(callId))?.status, "active");
  assert.equal(store.anrufHierBewacht(callId), true, "ein aktiver Anruf bleibt nach leseCall bewacht");
  await alsKunde(db, KUNDE);
  await db.query("UPDATE call SET status = 'completed' WHERE id = $1", [callId]);
  assert.equal((await store.leseCall(callId))?.status, "completed");
  assert.equal(store.anrufHierBewacht(callId), false, "ein in der Datenbank beendeter Anruf ist nach leseCall nicht mehr bewacht");
});

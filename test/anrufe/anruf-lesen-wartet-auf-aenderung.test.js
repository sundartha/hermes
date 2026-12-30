import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { alsKunde, datenbankMitKunde, gegenproben, gespeicherterAnruf, instanzAuf, schranke } from "../helpers/anruf-lesen-speicher.js";

const KUNDE = "t_7859_aenderung";
const GEGENPROBEN = 20;
const ZEITGRENZE_MS = 30_000;
const GRUND = "besetzt";
const KONVERSATION = "conv_7859_zweite_aenderung";

const ZEILE_SICHERN_SQL = "SELECT row_to_json(c) AS zeile FROM call c WHERE id = $1";
const ZEILE_LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const ZEILE_EINSETZEN_SQL = "INSERT INTO call SELECT * FROM json_populate_record(NULL::call, $1::json)";

async function lesenNachGehaltenerAenderung(t, { db, store }, { callId, gehalten }) {
  await warteBis(t, { quellen: [gehalten.halteliste] }, () => gehalten.zustand.gehalten > 0);
  const lesen = store.leseCallUngebunden(callId);
  await gegenproben(db, GEGENPROBEN);
  gehalten.oeffnen();
  return lesen;
}

test("Aenderung K5: laeuft eine Aenderung der Anrufzeile noch, liest leseCallUngebunden erst nach ihr und liefert den neuen failureReason", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await datenbankMitKunde(KUNDE);
  const instanz = await instanzAuf(db);
  const callId = await gespeicherterAnruf(instanz.store, KUNDE);
  const gehalten = schranke(() => gehalten.zustand.gehalten === 0);
  instanz.verbindung.vorAnweisung = gehalten.pruefe;
  const aendern = instanz.store.recordFailureReason(callId, GRUND);
  const gelesen = await lesenNachGehaltenerAenderung(t, { db, ...instanz }, { callId, gehalten });
  await aendern;
  assert.equal(gelesen?.failureReason, GRUND);
});

test("Aenderung K6: ist die erste von zwei Aenderungen fertig und die zweite laeuft noch, liefert leseCallUngebunden den Wert der zweiten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await datenbankMitKunde(KUNDE);
  const instanz = await instanzAuf(db);
  const callId = await gespeicherterAnruf(instanz.store, KUNDE);
  const ersteFertig = { erreicht: false };
  const gehalten = schranke(() => ersteFertig.erreicht && gehalten.zustand.gehalten === 0);
  instanz.verbindung.vorAnweisung = gehalten.pruefe;
  const erste = instanz.store.recordFailureReason(callId, GRUND);
  const zweite = instanz.store.recordElevenlabsConversationId(callId, KONVERSATION);
  await erste;
  ersteFertig.erreicht = true;
  const gelesen = await lesenNachGehaltenerAenderung(t, { db, ...instanz }, { callId, gehalten });
  await zweite;
  assert.equal(gelesen?.elevenlabsConversationId, KONVERSATION);
  assert.equal(gelesen?.failureReason, GRUND);
});

test("Aenderung K7: fand eine Ergebnis-Aenderung die Zeile eines eigenen Anrufs nicht und steht sie danach wieder in der Datenbank, liefert leseCall den Anruf", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await alsKunde(db, KUNDE);
  const [{ zeile }] = (await db.query(ZEILE_SICHERN_SQL, [callId])).rows;
  await db.query(ZEILE_LOESCHEN_SQL, [callId]);
  assert.equal(await store.recordProviderCallResult(callId, { summary: "Termin vereinbart" }), null);
  await alsKunde(db, KUNDE);
  await db.query(ZEILE_EINSETZEN_SQL, [JSON.stringify(zeile)]);
  const gelesen = await store.leseCall(callId);
  assert.equal(gelesen?.id, callId, "leseCall liefert den wieder eingesetzten Anruf aus der Datenbank");
  assert.equal(gelesen.status, "active");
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

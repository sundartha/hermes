import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE_A = "t_kennung_a";
const KUNDE_B = "t_kennung_b";
const ANBIETERKENNUNG = "v3:kennung-des-anrufs";
const NULLZEICHEN = "\u0000";

const alsKunde = (db, kunde) => db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);

function nurEineVerbindung(db) {
  const belegt = new AsyncLocalStorage();
  let frei = Promise.resolve();
  return {
    withClient(arbeit) {
      if (belegt.getStore()) return Promise.reject(new Error("Testaufbau: Hermes verlangt eine zweite Verbindung, waehrend es die erste noch haelt"));
      const client = { query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) };
      const lauf = frei.then(() => belegt.run(true, () => arbeit(client)));
      frei = lauf.catch(() => undefined);
      return lauf;
    },
  };
}

async function instanzAuf(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function zweiInstanzenUndZweiKunden() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = nurEineVerbindung(db);
  const a = await instanzAuf(runner);
  for (const kunde of [KUNDE_A, KUNDE_B]) {
    await alsKunde(db, kunde);
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kunde]);
  }
  return { db, a, b: await instanzAuf(runner) };
}

async function anrufVon(store, tenantId, felder = {}) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000510", to: "+4915112349510", goal: "Termin vereinbaren", tenantId, provider: "telnyx" });
  Object.assign(call, felder);
  await store.persistCall(call.id);
  await store.schreibvorgaengeAbwarten();
  return call.id;
}

const ohneNebentabelle = (db) => db.query("DELETE FROM anruf_schluessel");

async function zeilenVon(db, kunde, sql) {
  await alsKunde(db, kunde);
  return (await db.query(sql)).rows;
}

test("Eine andere Instanz findet einen Anruf ueber Anruf-Id und Anbieterkennung, ueber eine unbekannte Kennung keinen", async () => {
  const { db, a, b } = await zweiInstanzenUndZweiKunden();
  await anrufVon(a, KUNDE_A, { twilioSid: "v3:kennung-eines-anderen" });
  const callId = await anrufVon(a, KUNDE_B, { twilioSid: ANBIETERKENNUNG });
  await ohneNebentabelle(db);
  const gefunden = [];
  for (const kennung of [callId, ANBIETERKENNUNG, "v3:gibt-es-nicht"]) {
    const anruf = await b.leseCall(kennung);
    gefunden.push({ kennung, id: anruf?.id ?? null, kunde: anruf?.tenantId ?? null });
  }
  assert.deepEqual(gefunden, [
    { kennung: callId, id: callId, kunde: KUNDE_B },
    { kennung: ANBIETERKENNUNG, id: callId, kunde: KUNDE_B },
    { kennung: "v3:gibt-es-nicht", id: null, kunde: null },
  ]);
});

test("Eine Kennung mit Nullzeichen gilt als unbekannt, statt einen Datenbankfehler auszuloesen", async () => {
  const { a, b } = await zweiInstanzenUndZweiKunden();
  const callId = await anrufVon(a, KUNDE_A, { twilioSid: ANBIETERKENNUNG });
  assert.equal(await b.leseCall(`${callId}${NULLZEICHEN}`), null);
  assert.equal(await b.leseCall(`${ANBIETERKENNUNG}${NULLZEICHEN}`), null);
});

test("Ist eine Kennung die Id eines Anrufs und die Anbieterkennung eines anderen, gewinnt der Anruf mit dieser Id", async () => {
  const { db, a, b } = await zweiInstanzenUndZweiKunden();
  const callId = await anrufVon(a, KUNDE_B);
  await anrufVon(a, KUNDE_A, { id: "call_0_steht_vorn", twilioSid: callId });
  await ohneNebentabelle(db);
  assert.equal((await b.leseCall(callId))?.id, callId);
});

test("Eine andere Instanz uebernimmt einen laufenden Anruf nur ueber seine Anruf-Id, nicht ueber die Anbieterkennung", async () => {
  const { db, a, b } = await zweiInstanzenUndZweiKunden();
  const callId = await anrufVon(a, KUNDE_A, { twilioSid: ANBIETERKENNUNG });
  await ohneNebentabelle(db);
  assert.equal(await b.attachActiveCall(ANBIETERKENNUNG), null);
  assert.equal((await b.attachActiveCall(callId))?.id, callId);
});

const SCHREIBT_ZUM_ANRUF = [
  {
    was: "eine Aufgabe",
    schreibe: (store, callId) => store.addActionItem(callId, "Rueckruf bei Meier", "todo"),
    lesen: "SELECT tenant_id, call_id, text AS wert FROM action_item",
    wert: "Rueckruf bei Meier",
  },
  {
    was: "eine Benachrichtigung",
    schreibe: (store, callId) => store.addNotification("Anruf beendet", "Termin steht", callId),
    lesen: "SELECT tenant_id, call_id, title AS wert FROM notification",
    wert: "Anruf beendet",
  },
  {
    was: "den Fehlergrund",
    schreibe: (store, callId) => store.recordFailureReason(callId, "busy"),
    lesen: "SELECT tenant_id, id AS call_id, failure_reason AS wert FROM call WHERE failure_reason IS NOT NULL",
    wert: "busy",
  },
  {
    was: "die Gespraechskennung",
    schreibe: (store, callId) => store.recordElevenlabsConversationId(callId, "conv_kennung"),
    lesen: "SELECT tenant_id, id AS call_id, elevenlabs_conversation_id AS wert FROM call WHERE elevenlabs_conversation_id IS NOT NULL",
    wert: "conv_kennung",
  },
];

for (const { was, schreibe, lesen, wert } of SCHREIBT_ZUM_ANRUF)
  test(`Speichert eine andere Instanz ${was} zu einem Anruf, landet das beim Kunden des Anrufs, und zu einem unbekannten Anruf wird nichts gespeichert`, async () => {
    const { db, a, b } = await zweiInstanzenUndZweiKunden();
    await anrufVon(a, KUNDE_A);
    const callId = await anrufVon(a, KUNDE_B);
    await ohneNebentabelle(db);
    await schreibe(b, "call_gibt_es_nicht");
    await schreibe(b, callId);
    assert.deepEqual(
      { beimKundenDesAnrufs: await zeilenVon(db, KUNDE_B, lesen), beimAnderenKunden: await zeilenVon(db, KUNDE_A, lesen) },
      { beimKundenDesAnrufs: [{ tenant_id: KUNDE_B, call_id: callId, wert }], beimAnderenKunden: [] },
    );
  });

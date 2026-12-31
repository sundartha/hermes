import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

async function speicherMitAnruf() {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return { store, db, callId: call.id };
}

test("Zwei gleichzeitige Aktionspunkte mit gleichem Text: einer wird angelegt, der zweite meldet duplicate und schreibt keinen zweiten Punkt", async () => {
  const { store, callId } = await speicherMitAnruf();
  const [erster, zweiter] = await Promise.all([
    store.addActionItem(callId, "Rueckruf bei Meier", "todo"),
    store.addActionItem(callId, "Rueckruf bei Meier", "todo"),
  ]);
  assert.equal(erster.duplicate, false);
  assert.equal(zweiter.duplicate, true);
  assert.equal(zweiter.item.id, erster.item.id);
  assert.deepEqual((await aufgabenAmAnruf(store, callId)).map((punkt) => punkt.id), [erster.item.id]);
});

test("Scheitert das Schreiben des gleichzeitig doppelt angelegten Punkts, bekommen beide Aufrufer den Fehler, und der andere Punkt bleibt am Anruf", async (t) => {
  const { store, db, callId } = await speicherMitAnruf();
  await store.addActionItem(callId, "Fremder Punkt", "todo");
  const { meldung, beheben } = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "action_item", bei: "INSERT" });
  const ergebnis = await Promise.allSettled([
    store.addActionItem(callId, "Rueckruf bei Meier", "todo"),
    store.addActionItem(callId, "Rueckruf bei Meier", "todo"),
  ]);
  assert.deepEqual(ergebnis.map(({ reason }) => reason?.message), [meldung, meldung]);
  assert.deepEqual((await aufgabenAmAnruf(store, callId)).map((punkt) => punkt.text), ["Fremder Punkt"]);
  assert.equal((await store.leseCall(callId)).actionItemIds.length, 1);
  await beheben();
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { ergebnisZustand } from "../../src/anrufe/ergebnis-zustand.ts";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";

const AGENT = ["agent", "Guten Tag, hier spricht ein KI-Assistent."];
const MENUE = ["agent", "Hallo? Ist da jemand?"];
const GEGENSEITE = ["caller", "Praxis Dr. Beispiel, guten Tag."];

async function angenommenerAnruf(store, zeilen) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112349921", goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  for (const [role, text] of zeilen) await store.addTranscript(call.id, role, text);
  store.endCallRecord(call.id, "completed");
  await store.save();
  await store.drainFlushes();
  return call.id;
}

async function schliessen(store, callId) {
  await store.purgeTranscript(callId);
  await store.save();
  await store.drainFlushes();
}

async function nachNeustart(store, callId) {
  await store.init();
  return store.leseCall(callId);
}

const FAELLE = [
  ["erst nur Agent, danach spricht verspätet die Gegenseite", [AGENT, MENUE], [GEGENSEITE], ["not_done", "menu-only"]],
  ["erst spricht die Gegenseite, danach kommen verspätet nur Agent-Zeilen", [AGENT, GEGENSEITE], [MENUE], ["unconfirmed", null]],
];

for (const [name, vorher, verspaetet, erwartet] of FAELLE) {
  test(`Transkript zweimal geschlossen (${name}): das Ergebnis bleibt beim Wert des ersten Schließens`, async () => {
    const { store } = await makePgTestStore();
    const callId = await angenommenerAnruf(store, vorher);
    await schliessen(store, callId);
    for (const [role, text] of verspaetet) await store.addTranscript(callId, role, text);
    await schliessen(store, callId);

    const call = await nachNeustart(store, callId);
    assert.deepEqual(call.transcript, [], "nach dem zweiten Schließen ist keine Zeile mehr da");
    const { result_state, result_reason } = ergebnisZustand(call);
    assert.deepEqual([result_state, result_reason], erwartet, "die verspäteten Zeilen ändern das Ergebnis des ersten Schließens nicht");
  });
}

test("Transkript geschlossen, danach wird der Anruf erneut gespeichert: 'nur Telefonmenü' geht dabei nicht verloren", async () => {
  const { store } = await makePgTestStore();
  const callId = await angenommenerAnruf(store, [AGENT, MENUE]);
  await schliessen(store, callId);
  await store.markBilled(callId);
  await store.save();
  await store.drainFlushes();

  const call = await nachNeustart(store, callId);
  const { result_state, result_reason } = ergebnisZustand(call);
  assert.deepEqual([result_state, result_reason], ["not_done", "menu-only"]);
});

test("Transkript eines angenommenen Anrufs ohne jede Zeile geschlossen: kein 'nur Telefonmenü', denn niemand hat etwas gesagt", async () => {
  const { store } = await makePgTestStore();
  const callId = await angenommenerAnruf(store, []);
  await schliessen(store, callId);

  const call = await nachNeustart(store, callId);
  assert.notEqual(ergebnisZustand(call).result_reason, "menu-only");
});

test("Transkript erst ohne jede Zeile geschlossen, danach kommen verspätet nur Agent-Zeilen: das erste Schließen legt nichts fest, das Ergebnis ist 'nur Telefonmenü'", async () => {
  const { store } = await makePgTestStore();
  const callId = await angenommenerAnruf(store, []);
  await schliessen(store, callId);
  for (const [role, text] of [AGENT, MENUE]) await store.addTranscript(callId, role, text);
  await schliessen(store, callId);

  const call = await nachNeustart(store, callId);
  assert.deepEqual(call.transcript, [], "nach dem zweiten Schließen ist keine Zeile mehr da");
  const { result_state, result_reason } = ergebnisZustand(call);
  assert.deepEqual([result_state, result_reason], ["not_done", "menu-only"], "ein Schließen ohne gelöschte Zeile darf 'nur Telefonmenü' nicht schon verneinen");
});

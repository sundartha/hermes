import assert from "node:assert/strict";
import { test } from "node:test";

import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, baueElMitStore, baueStore, isoVor, makeAnbieter, mitAnbieter, okAntwort } from "../_iel-inbound-harness.js";

const RUNDEN_JE_SPEICHERUNG = 50;

const ZEILEN = [
  { role: "agent", message: "Guten Tag." },
  { role: "user", message: "Hallo." },
  { role: "agent", message: "Wie geht es Ihnen?" },
];

const gespraech = (anzahl) => ({
  ...CONVERSATION_DONE_WITH_ANALYSIS,
  conversation_id: CONV_ID,
  status: "in-progress",
  transcript: ZEILEN.slice(0, anzahl),
  analysis: null,
  metadata: { call_duration_secs: 3 },
});

async function verzoegern() {
  for (let runde = 0; runde < RUNDEN_JE_SPEICHERUNG; runde++) await new Promise((weiter) => setImmediate(weiter));
}

function baueElMitLangsamemSpeicher(state, { ausfaelle = 0 } = {}) {
  const basis = baueStore(state, {});
  let offeneAusfaelle = ausfaelle;
  return baueElMitStore({
    ...basis,
    addTranscript: async (callId, role, text) => {
      await verzoegern();
      if (offeneAusfaelle-- > 0) throw new Error("Datenbank nicht erreichbar");
      return basis.addTranscript(callId, role, text);
    },
  });
}

function seedLaufenden(zusatz = {}) {
  const anker = isoVor(3);
  const call = seedCall({
    id: "call_async_schreiber",
    answeredAt: anker,
    startedAt: anker,
    elevenlabsConversationId: CONV_ID,
    ...zusatz,
  });
  return { call, state: seedState({ calls: [call] }) };
}

function gespeichert(state, call) {
  const { transcript } = state.calls.find((eintrag) => eintrag.id === call.id);
  return transcript.map((zeile) => zeile.text);
}

test("Fragen zwei Abrufe zugleich dasselbe Gespräch ab, steht jede Zeile genau einmal und in der richtigen Reihenfolge im Transkript", async () => {
  const { call, state } = seedLaufenden();
  const anbieter = makeAnbieter(async () => okAntwort(gespraech(2)));
  const el = baueElMitLangsamemSpeicher(state);
  await mitAnbieter({ state, anbieter }, () => Promise.all([el.endActiveCall(call.id), el.endActiveCall(call.id)]));
  assert.deepEqual(gespeichert(state, call), ["Guten Tag.", "Hallo."]);
});

test("Kommt ein dritter Abruf dazu, während der zweite noch speichert, steht jede Zeile genau einmal und in der richtigen Reihenfolge im Transkript", async () => {
  const { call, state } = seedLaufenden();
  const zeilenJeAbruf = [2, 3, 3];
  const anbieter = makeAnbieter(async () => okAntwort(gespraech(zeilenJeAbruf.shift())));
  const el = baueElMitLangsamemSpeicher(state);
  await mitAnbieter({ state, anbieter }, async () => {
    const erster = el.endActiveCall(call.id);
    const zweiter = el.endActiveCall(call.id);
    await erster;
    await Promise.all([zweiter, el.endActiveCall(call.id)]);
  });
  assert.deepEqual(gespeichert(state, call), ["Guten Tag.", "Hallo.", "Wie geht es Ihnen?"]);
});

test("Scheitert bei zwei gleichzeitigen Abrufen das Speichern des ersten an der Datenbank, schreibt der zweite das Transkript trotzdem vollständig", async () => {
  const { call, state } = seedLaufenden();
  const anbieter = makeAnbieter(async () => okAntwort(gespraech(2)));
  const el = baueElMitLangsamemSpeicher(state, { ausfaelle: 1 });
  await mitAnbieter({ state, anbieter }, () =>
    Promise.allSettled([el.endActiveCall(call.id), el.endActiveCall(call.id)]),
  );
  assert.deepEqual(gespeichert(state, call), ["Guten Tag.", "Hallo."]);
});

test("Beendet Hermes einen Anruf, wird das Gespräch gespeichert", async () => {
  const { call, state } = seedLaufenden();
  const anbieter = makeAnbieter(async () => okAntwort(gespraech(2)));
  const el = baueElMitLangsamemSpeicher(state);
  await mitAnbieter({ state, anbieter }, () => el.endActiveCall(call.id));
  assert.deepEqual(gespeichert(state, call), ["Guten Tag.", "Hallo."]);
});

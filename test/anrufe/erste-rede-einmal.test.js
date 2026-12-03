import assert from "node:assert/strict";
import { test } from "node:test";

import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { baueHarness, leererZustand, makeAnbieter, mitAnbieter, okAntwort, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const GESPRAECH_S = 240;
const MERKLISTE = 100;
const OHNE_AGENT_SATZ = { ...CONVERSATION_DONE_WITH_ANALYSIS, transcript: [{ role: "user", message: "Hallo" }] };

const zeilenFuer = (zeilen, callId) => zeilen.filter((zeile) => zeile.includes("agent_erste_rede") && zeile.endsWith(`call=${callId}`));

function aufnahme(t) {
  const zeilen = [];
  t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
  return zeilen;
}

async function mitAnrufen(anzahl, antwort, lauf) {
  const state = leererZustand();
  const anrufe = Array.from({ length: anzahl }, () => seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: true }));
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(antwort()));
  await mitAnbieter({ state, anbieter }, () => lauf({ harness, anrufe, anbieter }));
}

test("6539-E1: sichern zwei Wege nacheinander das Ergebnis desselben Anrufs, steht agent_erste_rede einmal im Log", async (t) => {
  const zeilen = aufnahme(t);
  await mitAnrufen(1, () => CONVERSATION_DONE_WITH_ANALYSIS, async ({ harness, anrufe }) => {
    await harness.el.awaitAndPersistInboundElResult(anrufe[0].id);
    await harness.el.awaitAndPersistInboundElResult(anrufe[0].id);
  });
  assert.equal(zeilen.filter((zeile) => zeile.includes("agent_erste_rede")).length, 1);
});

test("6539-E2: ein Ergebnis ohne Agent-Satz verbraucht die Meldung nicht, ein spaeteres mit Agent-Satz meldet", async (t) => {
  const zeilen = aufnahme(t);
  let antwort = OHNE_AGENT_SATZ;
  await mitAnrufen(1, () => antwort, async ({ harness, anrufe }) => {
    await harness.el.awaitAndPersistInboundElResult(anrufe[0].id);
    assert.deepEqual(zeilenFuer(zeilen, anrufe[0].id), []);
    antwort = CONVERSATION_DONE_WITH_ANALYSIS;
    await harness.el.awaitAndPersistInboundElResult(anrufe[0].id);
    assert.equal(zeilenFuer(zeilen, anrufe[0].id).length, 1);
  });
});

test("6539-E3: die Merkliste haelt die juengsten Anrufe und vergisst den aeltesten zuerst", async (t) => {
  const zeilen = aufnahme(t);
  await mitAnrufen(MERKLISTE + 1, () => CONVERSATION_DONE_WITH_ANALYSIS, async ({ harness, anrufe }) => {
    for (const anruf of anrufe) await harness.el.awaitAndPersistInboundElResult(anruf.id);
    const juengster = anrufe[MERKLISTE];
    const zweiter = anrufe[1];
    const aeltester = anrufe[0];
    for (const anruf of [juengster, zweiter, aeltester]) await harness.el.awaitAndPersistInboundElResult(anruf.id);
    assert.equal(zeilenFuer(zeilen, juengster.id).length, 1);
    assert.equal(zeilenFuer(zeilen, zweiter.id).length, 1);
    assert.equal(zeilenFuer(zeilen, aeltester.id).length, 2);
  });
});

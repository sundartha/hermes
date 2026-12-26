import assert from "node:assert/strict";
import { test } from "node:test";

import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { warteBis } from "../pg-helpers.js";
import {
  POLL_MS,
  RUHE_TAKTE,
  baueHarness,
  beendeSchleifen,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  leererZustand,
  ruhe,
  seedAusgehenderElCall,
} from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const GESPRAECH_S = 240;
const RUNDEN_JE_SCHRITT = 20;

function haltAbrufFest(anbieter) {
  let freigeben;
  const tor = new Promise((resolve) => {
    freigeben = resolve;
  });
  anbieter.setzeAntwort(() => tor);
  return freigeben;
}

async function ruhezeitVergeht(t) {
  for (let runde = 0; runde < RUNDEN_JE_SCHRITT; runde += 1) await new Promise((weiter) => setImmediate(weiter));
  t.mock.timers.tick(RUHE_TAKTE * POLL_MS);
  for (let runde = 0; runde < RUNDEN_JE_SCHRITT; runde += 1) await new Promise((weiter) => setImmediate(weiter));
}

test("Abfrage durch den Lauf: ein unbekannter Anruf und ein Anruf ohne Gespraech fragen den Anbieter nicht", async () => {
  const state = leererZustand();
  const ohneGespraech = seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: false });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf("call_unbekannt");
    await harness.el.abfrageDurchLauf(ohneGespraech.id);
    await ruhe(RUHE_TAKTE);
  });

  assert.equal(anbieter.gets, 0);
});

test("Abfrage durch den Lauf: ein zweiter Aufruf waehrend der laufenden Abfrage startet keine zweite Kette", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: true });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));

  await mitAnbieter({ state, anbieter }, async () => {
    const freigeben = haltAbrufFest(anbieter);
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);
    await harness.el.abfrageDurchLauf(call.id);
    await ruhe(RUHE_TAKTE);
    assert.equal(anbieter.offen, 1);
    assert.equal(anbieter.gets, 1);
    freigeben(okAntwort(CONVERSATION_IN_PROGRESS));
    await beendeSchleifen(state, anbieter, t);
  });

  assert.equal(anbieter.maxOffen, 1);
});

test("Schleifen beenden: solange eine Anfrage beim Anbieter offen ist, endet es auch nach der Ruhezeit nicht, nach der Antwort schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = makeAnbieter();
  const antworten = haltAbrufFest(anbieter);
  const anfrage = anbieter.fetch("https://el.test/v1/convai/conversations/conv_offen", { method: "GET" });
  assert.equal(anbieter.offen, 1, "Testaufbau: die Anfrage ist gestellt und unbeantwortet");
  t.mock.timers.enable({ apis: ["setTimeout"] });

  let beendet = false;
  const beenden = beendeSchleifen(leererZustand(), anbieter, t).then(() => {
    beendet = true;
  });
  await ruhezeitVergeht(t);
  assert.equal(beendet, false, "beendeSchleifen endet, obwohl der Anbieter noch nicht geantwortet hat: Tests danach übersehen späte Anfragen");

  antworten(okAntwort(CONVERSATION_IN_PROGRESS));
  await anfrage;
  while (!beendet && !t.signal.aborted) await ruhezeitVergeht(t);
  await beenden;
});

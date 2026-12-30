import assert from "node:assert/strict";
import { test } from "node:test";

import { AUSWERTUNG } from "../../src/begriffe/auswertung.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { warteBis } from "../pg-helpers.js";
import {
  POLL_MS,
  RUHE_TAKTE,
  baueElMitStore,
  baueStore,
  beendeSchleifen,
  isoVor,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  leererZustand,
  seedAusgehenderElCall,
} from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const GESPRAECH_S = 240;
const RUNDEN_JE_SCHRITT = 20;
const GESPRAECH_MIT_EINER_ZEILE = { ...CONVERSATION_IN_PROGRESS, transcript: [{ role: "agent", message: "Guten Tag, hier spricht die KI." }] };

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

test("Abfrage durch den Lauf: ein unbekannter Anruf und ein Anruf ohne Gespraech fragen den Anbieter nicht", { timeout: ZEITGRENZE_MS }, async () => {
  const state = leererZustand();
  const ohneGespraech = seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: false });
  const el = baueElMitStore(baueStore(state, {}));
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));

  await mitAnbieter({ state, anbieter }, async () => {
    await el.abfrageDurchLauf("call_unbekannt");
    await el.abfrageDurchLauf(ohneGespraech.id);
    await offeneArbeitAbwarten();
  });

  assert.equal(anbieter.gets, 0, "Anfragen bei ElevenLabs");
});

test("Abfrage durch den Lauf: ein zweiter Aufruf waehrend der laufenden Abfrage startet keine zweite Kette", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: true });
  const el = baueElMitStore(baueStore(state, {}));
  const anbieter = makeAnbieter();
  const antworten = haltAbrufFest(anbieter);
  t.after(() => antworten(okAntwort(GESPRAECH_MIT_EINER_ZEILE)));

  await mitAnbieter({ state, anbieter }, async () => {
    await el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);
    await el.abfrageDurchLauf(call.id);
    antworten(okAntwort(GESPRAECH_MIT_EINER_ZEILE));
    await offeneArbeitAbwarten();
  });

  assert.equal(anbieter.gets, 1, "Anfragen bei ElevenLabs nach zwei Aufrufen, von denen der zweite in die offene Abfrage des ersten fiel");
});

function laufenderAnruf(state) {
  const call = seedAusgehenderElCall(state, { answeredVorS: GESPRAECH_S, mitGespraech: true });
  return { call, store: baueStore(state, {}) };
}

function beendeterAnrufOhneAuswertung(state) {
  const { call, store } = laufenderAnruf(state);
  Object.assign(call, { status: "completed", endedAt: isoVor(0), auswertung: AUSWERTUNG.OFFEN, naechsteAbfrage: "läuft" });
  const ergebnisBeanspruchen = async () => ({ auswertbar: true, gespraechGesichert: false });
  const ergebnisVerschieben = async () => {
    call.naechsteAbfrage = "geplant";
  };
  return { call, store: { ...store, ergebnisBeanspruchen, ergebnisVerschieben } };
}

for (const { lage, seedAnruf, ergebnis, erwartet } of [
  {
    lage: "Das Gespräch läuft noch, danach steht die neue Zeile im Transkript",
    seedAnruf: laufenderAnruf,
    ergebnis: (call) => call.transcript.map(({ role, text }) => ({ role, text })),
    erwartet: [{ role: "agent", text: "Guten Tag, hier spricht die KI." }],
  },
  {
    lage: "Der Anruf ist beendet, sein Ergebnis fehlt noch, danach ist die nächste Abfrage geplant",
    seedAnruf: beendeterAnrufOhneAuswertung,
    ergebnis: (call) => call.naechsteAbfrage,
    erwartet: "geplant",
  },
])
  test(`Eine Gesprächsabfrage zählt als laufende Arbeit, bis ElevenLabs geantwortet hat und das Ergebnis geschrieben ist: ${lage}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const state = leererZustand();
    const { call, store } = seedAnruf(state);
    const anbieter = makeAnbieter();
    const antworten = haltAbrufFest(anbieter);
    t.after(() => antworten(okAntwort(GESPRAECH_MIT_EINER_ZEILE)));

    await mitAnbieter({ state, anbieter }, async () => {
      await baueElMitStore(store).abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);

      let fertig = false;
      const ende = offeneArbeitAbwarten().then(() => {
        fertig = true;
      });
      await new Promise((weiter) => setImmediate(weiter));
      assert.equal(fertig, false, "Hermes meldet keine laufende Arbeit mehr, obwohl ElevenLabs noch nicht geantwortet hat");

      antworten(okAntwort(GESPRAECH_MIT_EINER_ZEILE));
      await ende;
      assert.deepEqual(ergebnis(call), erwartet);
    });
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

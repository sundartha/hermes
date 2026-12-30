import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { ELEVENLABS_HOECHSTDAUER_S } from "../../src/begriffe/anrufe.ts";
import { nachlaufPolitikFuer, pollDarfWirken } from "../../src/elevenlabs/nachlauf-politik.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { POLL_TIMEOUT_REASON } from "../../src/begriffe/failure-reason.ts";
import {
  CONVERSATION_DONE_WITH_ANALYSIS,
  CONVERSATION_IN_PROGRESS,
} from "../fixtures/elevenlabs-conversations.js";
import { jetztDatum, offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  CONV_ID,
  INBOUND_FROM,
  INBOUND_TO,
  baueHarness,
  beendeSchleifen,
  isoVor,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  seedInboundElCall,
} from "../_iel-inbound-harness.js";

const MINDEST_TAKTE = 3;
const ZWANZIG_MINUTEN_S = 1200;
const NEXT_STEP_TEXT = "Rueckruf am Montag";
const GESPRAECH_S = 240;
const FRIST_UEBERZUG_S = 1;
const ZWEI_ABFRAGEN = 2;
const ZEITGRENZE_MS = 120_000;
const EINE_MINUTE_MS = 60_000;

steuereTestUhr({ art: "anhalten" });

function schleifeWachHalten(t) {
  const { port1 } = new MessageChannel();
  port1.ref();
  t.after(() => port1.close());
}

const INBOUND_DONE = Object.freeze({
  ...CONVERSATION_DONE_WITH_ANALYSIS,
  analysis: {
    ...CONVERSATION_DONE_WITH_ANALYSIS.analysis,
    data_collection_results: { next_steps: { data_collection_id: "next_steps", value: NEXT_STEP_TEXT } },
  },
});

function seedOutboundElCall(state, { answeredVorS }) {
  const call = ops.createCall(state, {
    direction: "outbound",
    from: INBOUND_TO,
    to: INBOUND_FROM,
    goal: "Termin vereinbaren",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  call.elevenlabsConversationId = CONV_ID;
  call.startedAt = isoVor(answeredVorS);
  call.answeredAt = call.startedAt;
  return call;
}

const ERWARTET_HEUTE = {
  ankerNachziehen: true,
  beendeVersuch: "el",
  endeAnker: "jetzt",
  frischPruefenNachAbruf: false,
};
const ERWARTET_INBOUND_EL = {
  ankerNachziehen: false,
  beendeVersuch: "traeger",
  endeAnker: "carrier_ende",
  frischPruefenNachAbruf: true,
};
const EL_INBOUND = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;

test("IEL-B4-1: nachlaufPolitikFuer waehlt je Brueckenzustand die richtige Politik, pollDarfWirken sperrt nur Ende und Rueckfall", () => {
  const faelle = [
    [{ direction: "outbound" }, ERWARTET_HEUTE],
    [{ direction: "inbound", costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET }, ERWARTET_HEUTE],
    [{ costProfile: EL_INBOUND }, ERWARTET_INBOUND_EL],
    [{ costProfile: EL_INBOUND, elevenlabsConversationId: CONV_ID }, ERWARTET_INBOUND_EL],
    [{ costProfile: EL_INBOUND, elevenlabsConversationId: CONV_ID, elFallbackAt: isoVor(1) }, ERWARTET_INBOUND_EL],
    [null, ERWARTET_HEUTE],
  ];
  for (const [call, erwartet] of faelle) assert.partialDeepStrictEqual({ ...nachlaufPolitikFuer(call) }, erwartet);

  assert.equal(pollDarfWirken({ status: "active", costProfile: EL_INBOUND, elevenlabsConversationId: CONV_ID }), true);
  assert.equal(pollDarfWirken({ status: "completed" }), false);
  assert.equal(pollDarfWirken({ status: "active", costProfile: EL_INBOUND, elFallbackAt: isoVor(1) }), false);
  assert.equal(pollDarfWirken(null), false);
});

test("IEL-B4-2: Inbound done -> einmal gebucht, kein next_steps-Item, Anker und Leitung unberuehrt", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const ankerVorher = call.answeredAt;
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
  });

  assert.deepEqual(harness.store.aufgaben, []);
  assert.equal(harness.gebucht.length, 1);
  assert.ok(call.billedAt);
  assert.equal(call.answeredAt, ankerVorher);
  assert.equal(anbieter.deletes, 0);
  assert.deepEqual(harness.traegerAuflegen, []);
});

test("IEL-B4-2P: dieselbe Fixture als Outbound-EL-Call -> weder eine Aufgabe noch eine Zusammenfassung vom Anbieter", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedOutboundElCall(state, { answeredVorS: GESPRAECH_S });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
  });

  assert.equal(call.summary, null);
  assert.deepEqual(harness.store.aufgaben, []);
});

test("IEL-B4-5O: ein vor 20 min abgehobener Outbound-EL-Call ohne eigene Hoechstdauer wird weiter abgefragt, kein Deckel von 600 s beendet ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedOutboundElCall(state, { answeredVorS: ZWANZIG_MINUTEN_S });
  const harness = baueHarness(state);
  const transcript = [{ role: "agent", message: "Guten Tag." }, { role: "user", message: "Hallo." }];
  const anbieter = makeAnbieter(async () => okAntwort({ ...CONVERSATION_IN_PROGRESS, transcript }));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse, harness.ereignisse] }, () => anbieter.gets >= MINDEST_TAKTE || call.status !== "active");
    assert.equal(call.status, "active", "das Gespraech laeuft nach 20 min weiter");
    await beendeSchleifen(state, anbieter, t);
  });
});

test("IEL-B4-5P: Positiv-Kontrolle - Outbound-EL-Call ohne eigene Hoechstdauer schliesst 7200 s nach dem Abheben im ersten Takt ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedOutboundElCall(state, { answeredVorS: ELEVENLABS_HOECHSTDAUER_S + FRIST_UEBERZUG_S });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
  });

  assert.notEqual(call.status, "active");
  assert.equal(call.failureReason, POLL_TIMEOUT_REASON);
});

async function zweiAbfragenImSelbenAbruf(t) {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const erste = baueHarness(state);
  const zweite = baueHarness(state);
  const { promise: tor, resolve: freigeben } = Promise.withResolvers();
  const anbieter = makeAnbieter(() => tor);

  await mitAnbieter({ state, anbieter }, async () => {
    for (const harness of [erste, zweite]) await harness.einLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === ZWEI_ABFRAGEN);
    freigeben(okAntwort(INBOUND_DONE));
    await offeneArbeitAbwarten();
  });
  return {
    call,
    gebuchteMinuten: [...erste.gebucht, ...zweite.gebucht],
    detektorZaehlungen: [...erste.detektorZaehlungen, ...zweite.detektorZaehlungen],
  };
}

test("IEL-B4-10: sehen zwei Abfragen gleichzeitig dasselbe fertige Gespraech, endet der Anruf einmal und wird einmal gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const { call, gebuchteMinuten, detektorZaehlungen } = await zweiAbfragenImSelbenAbruf(t);
  assert.equal(call.status, "completed");
  assert.deepEqual(gebuchteMinuten, [4]);
  assert.deepEqual(detektorZaehlungen, [call.id]);
});

test("IEL-B4-12: ein eingehender Anruf im Rueckfall wird nicht bei ElevenLabs abgefragt und dadurch weder beendet noch gebucht", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  ops.markInboundElFallback(state, call.id, jetztDatum().toISOString());
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.einLauf(call.id);
    await offeneArbeitAbwarten();
  });

  assert.equal(anbieter.gets, 0);
  assert.equal(call.status, "active");
  assert.equal(call.billedAt, null);
});

test("IEL-B4-13: Rueckfall waehrend eines laufenden Abrufs -> kein Abschluss, keine Buchung, kein weiterer Abruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const harness = baueHarness(state);
  const { promise: tor, resolve: freigeben } = Promise.withResolvers();
  const anbieter = makeAnbieter(() => tor);

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.einLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);
    ops.markInboundElFallback(state, call.id, jetztDatum().toISOString());
    freigeben(okAntwort(INBOUND_DONE));
    await offeneArbeitAbwarten();
    await harness.einLauf(call.id);
    await offeneArbeitAbwarten();
  });

  assert.equal(call.status, "active");
  assert.equal(call.billedAt, null);
  assert.deepEqual(harness.gebucht, []);
  assert.equal(anbieter.gets, 1, "auch der naechste Lauf fragt ElevenLabs nicht mehr");
});

test("IEL-B4-14: ein eingehender Anruf bleibt aktiv, bis ElevenLabs das Gespraech als fertig meldet, und endet dann einmal zu genau diesem Zeitpunkt", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: ZWANZIG_MINUTEN_S });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));
  let fertigGemeldetUm;

  await mitAnbieter({ state, anbieter }, async () => {
    for (let lauf = 0; lauf < MINDEST_TAKTE; lauf += 1) {
      await harness.einLauf(call.id);
      await offeneArbeitAbwarten();
      steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
    }
    assert.equal(anbieter.gets, MINDEST_TAKTE);
    assert.equal(call.status, "active");
    anbieter.setzeAntwort(async () => okAntwort(INBOUND_DONE));
    fertigGemeldetUm = jetztDatum().toISOString();
    await harness.einLauf(call.id);
    await offeneArbeitAbwarten();
  });

  assert.equal(call.endedAt, fertigGemeldetUm);
  assert.deepEqual(harness.gebucht, [23]);
});

test("IEL-B4-16: endActiveCall fuer Inbound-EL -> keine Anbieter-Zusammenfassung, Anker unveraendert", async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const ankerVorher = call.answeredAt;
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await withFetch(anbieter.fetch, () => harness.el.endActiveCall(call.id));

  assert.equal(call.summary, null);
  assert.equal(call.answeredAt, ankerVorher);
});

import { test } from "node:test";
import assert from "node:assert/strict";

import { voiceMinutesOf } from "../../src/billing/eingang.ts";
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
import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  CONV_ID,
  INBOUND_FROM,
  INBOUND_TO,
  RUHE_TAKTE,
  baueHarness,
  beendeSchleifen,
  isoVor,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  ruhe,
  seedInboundElCall,
} from "../_iel-inbound-harness.js";

const MINDEST_TAKTE = 3;
const ZWANZIG_MINUTEN_S = 1200;
const NEXT_STEP_TEXT = "Rueckruf am Montag";
const ENDE_NACH_S = 90;
const GESPRAECH_S = 240;
const GESPRAECH_MINUTEN_BIS_MARKER = 3;
const FRIST_UEBERZUG_S = 1;
const ZWEI_SCHLEIFEN = 2;
const ZEITGRENZE_MS = 120_000;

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
  naechsteSchritteAlsAufgabe: true,
  beendeVersuch: "el",
  endeAnker: "jetzt",
  frischPruefenNachAbruf: false,
};
const ERWARTET_INBOUND_EL = {
  ankerNachziehen: false,
  naechsteSchritteAlsAufgabe: false,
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

test("IEL-B4-2: Inbound done -> summarizeCall laeuft auf dem EL-Transkript, kein next_steps-Item, Anker und Leitung unberuehrt", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S, nachlaufVorS: ENDE_NACH_S });
  const ankerVorher = call.answeredAt;
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.zusammenfassungen.length === 1);
  });

  assert.deepEqual(harness.zusammenfassungen, [{ summary: null, rollen: ["agent", "caller"] }]);
  assert.deepEqual(await harness.store.callActionItems(call.id), []);
  assert.equal(harness.gebucht.length, 1);
  assert.ok(call.billedAt);
  assert.equal(call.answeredAt, ankerVorher);
  assert.equal(anbieter.deletes, 0);
  assert.deepEqual(harness.traegerAuflegen, []);
});

test("IEL-B4-2P: Positiv-Kontrolle - dieselbe Fixture als Outbound-EL-Call schreibt das next_steps-Item, aber keine Anbieter-Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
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
  assert.deepEqual((await harness.store.callActionItems(call.id)).map((item) => item.text), [NEXT_STEP_TEXT]);
});

const ERGEBNIS_SICHERN_FEHLER_FRAGMENT = "Anbieter-Ergebnis nicht gesichert";

test("IEL-B4-2Q: leseCall liefert beim Diagnose-Schreiben null -> kein Absturz, kein Fehler-Log, Anruf wird dennoch abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedOutboundElCall(state, { answeredVorS: GESPRAECH_S });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_DONE_WITH_ANALYSIS));

  const echtLeseCall = harness.store.leseCall;
  const echtRecordZaehlung = harness.store.recordElDetectorCounts;
  let nullAbJetzt = false;
  harness.store.leseCall = (id) => (nullAbJetzt ? Promise.resolve(null) : echtLeseCall(id));
  harness.store.recordElDetectorCounts = (id, zusatz) => {
    nullAbJetzt = true;
    return echtRecordZaehlung(id, zusatz);
  };

  const fehlerZeilen = [];
  const echtConsoleError = console.error;
  console.error = (...teile) => fehlerZeilen.push(teile.map(String).join(" "));
  try {
    await mitAnbieter({ state, anbieter }, async () => {
      await harness.el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
    });
  } finally {
    console.error = echtConsoleError;
  }

  assert.deepEqual(fehlerZeilen.filter((zeile) => zeile.includes(ERGEBNIS_SICHERN_FEHLER_FRAGMENT)), []);
  assert.ok(call.billedAt);
});

test("IEL-B4-3: Inbound done 90 s nach dem Carrier-Ende -> endedAt ist der Nachlauf-Marker, gebucht wird bis dorthin", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S, nachlaufVorS: ENDE_NACH_S });
  const marker = call.elNachlaufStartedAt;
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
  });

  assert.equal(call.endedAt, marker);
  assert.equal(voiceMinutesOf(call), GESPRAECH_MINUTEN_BIS_MARKER);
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

async function zweiSchleifenImSelbenAbruf(t) {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S, nachlaufVorS: ENDE_NACH_S });
  const erste = baueHarness(state);
  const zweite = baueHarness(state);
  let freigeben;
  const tor = new Promise((resolve) => {
    freigeben = resolve;
  });
  const anbieter = makeAnbieter(() => tor);
  const beide = () => [erste, zweite];
  const summe = (feld) => beide().reduce((anzahl, harness) => anzahl + harness[feld].length, 0);

  await mitAnbieter({ state, anbieter }, async () => {
    for (const harness of beide()) await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === ZWEI_SCHLEIFEN);
    freigeben(okAntwort(INBOUND_DONE));
    await warteBis(t, { quellen: [...beide().map((harness) => harness.ereignisse)] }, () => summe("zusammenfassungen") === 1);
    await ruhe(RUHE_TAKTE);
  });
  return { state, call, beide, summe, anbieter };
}

test("IEL-B4-10: zwei Schleifen im selben Abruf -> genau ein Abschluss, eine Buchung, eine Detektor-Zaehlung", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const { summe } = await zweiSchleifenImSelbenAbruf(t);
  assert.equal(summe("zusammenfassungen"), 1);
  assert.equal(summe("gebucht"), 1);
  assert.equal(summe("detektorZaehlungen"), 1);
});

test("IEL-B4-11: nach dem Abschluss haelt der Purge - ein weiterer Re-Arm schreibt kein Transkript zurueck", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const { state, call, beide, anbieter } = await zweiSchleifenImSelbenAbruf(t);
  await mitAnbieter({ state, anbieter }, async () => {
    await beide()[0].el.abfrageDurchLauf(call.id);
    await ruhe(MINDEST_TAKTE + RUHE_TAKTE);
  });
  assert.equal(call.transcript.length, 0);
});

test("IEL-B4-12: Neustart waehrend RUECKFALL -> kein Re-Arm, kein Abruf, keine Buchung", async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  ops.markInboundElFallback(state, call.id, new Date().toISOString());
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await new Promise((resolve) => setImmediate(resolve));
  });

  assert.equal(anbieter.gets, 0);
  assert.equal(call.status, "active");
  assert.equal(call.billedAt, null);
});

test("IEL-B4-13: Rueckfall waehrend eines laufenden Abrufs -> kein Abschluss, keine Buchung, Schleife endet", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const harness = baueHarness(state);
  let freigeben;
  const tor = new Promise((resolve) => {
    freigeben = resolve;
  });
  const anbieter = makeAnbieter(() => tor);

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);
    ops.markInboundElFallback(state, call.id, new Date().toISOString());
    freigeben(okAntwort(INBOUND_DONE));
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 0);
    await ruhe(RUHE_TAKTE);
  });

  assert.equal(call.status, "active");
  assert.equal(call.billedAt, null);
  assert.equal(harness.gebucht.length, 0);
  assert.equal(anbieter.gets, 1, "nach dem Riegel plant die Schleife keinen Folgetakt");
});

test("IEL-B4-14: GEBUNDEN ohne Nachlauf-Start -> keine eigene Frist; done schliesst genau einmal mit Ende = jetzt ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  schleifeWachHalten(t);
  const teststartMs = Date.now();
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: ZWANZIG_MINUTEN_S });
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(CONVERSATION_IN_PROGRESS));

  await mitAnbieter({ state, anbieter }, async () => {
    await harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.gets >= MINDEST_TAKTE);
    assert.equal(call.status, "active");
    anbieter.setzeAntwort(async () => okAntwort(INBOUND_DONE));
    await warteBis(t, { quellen: [harness.ereignisse] }, () => harness.gebucht.length === 1);
    await ruhe(RUHE_TAKTE);
  });

  assert.equal(harness.gebucht.length, 1);
  assert.ok(Date.parse(call.endedAt) >= teststartMs);
});

test("IEL-B4-16: endActiveCall fuer Inbound-EL -> keine Anbieter-Zusammenfassung, Anker unveraendert", async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S, nachlaufVorS: ENDE_NACH_S });
  const ankerVorher = call.answeredAt;
  const harness = baueHarness(state);
  const anbieter = makeAnbieter(async () => okAntwort(INBOUND_DONE));

  await withFetch(anbieter.fetch, () => harness.el.endActiveCall(call.id));

  assert.equal(call.summary, null);
  assert.equal(call.answeredAt, ankerVorher);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { makeCallLifecycle, makeFristenLauf, CAP_FAILURE_REASON, hangUpAction, billThunk, reattachActiveCall as reattachActiveCallCore } from "../../src/anrufe/eingang.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { cappedEndedAtMs, classifyCallTime } from "../../src/store/state-ops.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { warteBis } from "../pg-helpers.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 15000;
const MAX_DURATION_S = 180;
const RECENTLY_STARTED_MS = 30000;

function makeHarness({ callId = "call_ie2", storeErgaenzung = {} } = {}) {
  const call = {
    id: callId,
    tenantId: BOOTSTRAP_TENANT_ID,
    status: "active",
    provider: "telnyx",
    twilioSid: "CA_ie2",
    direction: "inbound",
    startedAt: new Date(Date.now() - RECENTLY_STARTED_MS).toISOString(),
    maxDurationS: MAX_DURATION_S,
  };
  let settleBill;
  const billed = new Promise((resolve) => {
    settleBill = resolve;
  });
  const store = {
    bewachteAnrufe: () => [call],
    leseCall: async (id) => (id === call.id ? call : null),
    leseCallUngebunden: async (id) => (id === call.id ? call : null),
    attachActiveCall: async (id) => (id === call.id ? call : null),
    setCallEndedAt: (id, status, endedAtIso) => {
      call.status = status;
      call.endedAt = endedAtIso;
      return call;
    },
    recordFailureReason: (id, reason) => {
      if (!call.failureReason) call.failureReason = reason;
    },
    ...storeErgaenzung,
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => settleBill(),
    releaseReserve: () => {},
    auflegen: auflegenUeber(() => ({ async endCall() {} })),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  return { lifecycle, call, billed, store };
}

const GEWAEHLT_VOR_1900_S_MS = 1_900_000;
const GEWAEHLT_VOR_7230_S_MS = 7_230_000;

function nieAbgehoben(vorMs) {
  const harness = makeHarness();
  Object.assign(harness.call, { startedAt: new Date(Date.now() - vorMs).toISOString(), answeredAt: null, maxDurationS: null });
  return harness;
}

test("Wiederanbindung: ein seit 1900 s klingelnder Anruf ohne eigene Hoechstdauer bleibt bestehen, 7230 s nach dem Waehlen endet er", async () => {
  const klingelt = nieAbgehoben(GEWAEHLT_VOR_1900_S_MS);
  const angebunden = await klingelt.lifecycle.reattachActiveCall(klingelt.call.id);
  assert.equal(klingelt.call.status, "active", "der klingelnde Anruf wird nach einem Neustart nicht beendet");
  assert.equal(angebunden.call?.id, klingelt.call.id);

  const haengt = nieAbgehoben(GEWAEHLT_VOR_7230_S_MS);
  const verworfen = await haengt.lifecycle.reattachActiveCall(haengt.call.id);
  await haengt.billed;
  assert.equal(verworfen.call, null);
  assert.equal(haengt.call.status, "failed");
});

function fristHarness(setzeHoechstdauerFrist) {
  const call = { id: "call_frist", tenantId: "tenant_frist", status: "active", twilioSid: "CA_frist", maxDurationS: 90 };
  const store = {
    bewachteAnrufe: () => [call],
    setzeHoechstdauerFrist,
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => {},
    releaseReserve: () => {},
    auflegen: auflegenUeber(() => ({})),
  });
  return { lifecycle, call };
}

test("Frist beim Anrufstart: armMaxDurationTimer schreibt Anruf, Mandant und Jetzt plus Hoechstdauer als Frist", (t) => {
  const geschrieben = [];
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
  const { lifecycle, call } = fristHarness(async (frist) => void geschrieben.push(frist));
  lifecycle.armMaxDurationTimer(call, call.twilioSid);
  assert.deepEqual(geschrieben, [{ callId: "call_frist", tenantId: "tenant_frist", faelligAt: "2031-01-01T00:01:30.000Z" }]);
});

for (const { fall, schreibe } of [
  { fall: "lehnt die Datenbank sie ab", schreibe: () => Promise.reject(new Error("schreiben verweigert")) },
  {
    fall: "bricht das Schreiben sofort ab",
    schreibe: () => {
      throw new Error("schreiben verweigert");
    },
  },
])
  test(`Frist beim Anrufstart: laesst sich die Frist nicht schreiben, laeuft der Anrufstart weiter: ${fall}`, async () => {
    const { lifecycle, call } = fristHarness(schreibe);
    lifecycle.armMaxDurationTimer(call, call.twilioSid);
    await offeneArbeitAbwarten();
    assert.equal(call.status, "active");
  });

function fristEl({ ohneKonversation }) {
  return {
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    elevenlabsConversationId: ohneKonversation ? null : "conv_ende",
  };
}

function fristBetrieb({ el = false, ohneCarrier = false, unbeantwortet = false, ohneKonversation = false } = {}) {
  const row = {
    id: "call_ende",
    tenantId: "tenant_ende",
    status: "active",
    provider: "telnyx",
    twilioSid: ohneCarrier ? "" : "CA_ende",
    direction: el ? "outbound" : "inbound",
    startedAt: "2026-01-01T00:00:00.000Z",
    answeredAt: unbeantwortet ? null : "2026-01-01T00:00:00.000Z",
    maxDurationS: MAX_DURATION_S,
    ...(el ? fristEl({ ohneKonversation }) : {}),
  };
  return { row, hangups: [], rechnungen: [], elEnden: [], gruendeBeimLoeschen: [], elFehler: false, aenderungen: new EventEmitter() };
}

function fristProzess(betrieb, { elEndeVerdrahtet = true } = {}) {
  const spiegel = [];
  const melde = () => betrieb.aenderungen.emit("aenderung");
  const store = {
    bewachteAnrufe: () => spiegel,
    leseCall: async (id) => spiegel.find((call) => call.id === id) ?? null,
    leseCallUngebunden: async (id) => spiegel.find((call) => call.id === id) ?? null,
    attachActiveCall: async (id) => {
      if (betrieb.row.status !== "active" || id !== betrieb.row.id) return null;
      if (!spiegel.some((call) => call.id === id)) spiegel.push({ ...betrieb.row });
      return spiegel.find((call) => call.id === id);
    },
    setCallEndedAt: async (id, status, endedAtIso) => {
      const call = spiegel.find((eintrag) => eintrag.id === id);
      Object.assign(call, { status, endedAt: endedAtIso });
      if (betrieb.row.status === "active") Object.assign(betrieb.row, { status, endedAt: endedAtIso });
      melde();
      return call;
    },
    recordFailureReason: (id, reason) => {
      spiegel.find((eintrag) => eintrag.id === id).failureReason = reason;
      if (!betrieb.row.failureReason) Object.assign(betrieb.row, { failureReason: reason });
      melde();
    },
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: (call) => {
      betrieb.rechnungen.push(call.id);
      melde();
    },
    releaseReserve: () => {},
    auflegen: auflegenUeber(() => ({
      async endCall(sid) {
        betrieb.hangups.push(sid);
        melde();
      },
    })),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    endActiveCall: elEndeVerdrahtet
      ? async (id) => {
          betrieb.elEnden.push(id);
          betrieb.gruendeBeimLoeschen.push(betrieb.row.failureReason);
          melde();
          if (betrieb.elFehler) throw new Error("el weg");
        }
      : null,
    awaitAndPersistInboundElResult: async () => {},
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  return { store, lifecycle };
}

async function fristAbgelaufen(t, betrieb, { bedingung, ...optionen }) {
  const prozess = fristProzess(betrieb, optionen);
  const call = await prozess.store.attachActiveCall("call_ende");
  await prozess.lifecycle.terminateExpiredCall(call);
  await warteBis(t, { quellen: [betrieb.aenderungen] }, bedingung);
  return prozess;
}

test("Frist-Ende: ist die Datenbank beim Beenden nicht lesbar, endet der Anruf trotzdem", async () => {
  const betrieb = fristBetrieb();
  const besitzer = fristProzess(betrieb);
  const call = await besitzer.store.attachActiveCall("call_ende");
  besitzer.store.attachActiveCall = async () => {
    throw new Error("db nicht erreichbar");
  };
  await besitzer.lifecycle.terminateExpiredCall(call);
  assert.equal(betrieb.row.status, "failed");
  assert.deepEqual(betrieb.hangups, ["CA_ende"]);
});

test("Frist-Ende: ausgehender EL-Anruf ohne Auflegeweg zum Netz loescht die EL-Konversation, der Anruf endet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.elEnden.length >= 1 && betrieb.row.status === "failed" && betrieb.rechnungen.length >= 1 });
  assert.deepEqual(betrieb.elEnden, ["call_ende"]);
  assert.equal(betrieb.row.status, "failed");
  assert.deepEqual(betrieb.rechnungen, ["call_ende"]);
});

test("Frist-Ende: scheitert das Loeschen der EL-Konversation, endet der Anruf trotzdem und wird einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  betrieb.elFehler = true;
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.row.status === "failed" && betrieb.rechnungen.length >= 1 });
  assert.equal(betrieb.row.status, "failed");
  assert.deepEqual(betrieb.rechnungen, ["call_ende"]);
});

test("Frist-Ende: ein EL-Anruf mit Weg zum Netz wird dort aufgelegt, die EL-Konversation loescht der Lauf nicht selbst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.hangups.length >= 1 });
  assert.deepEqual(betrieb.hangups, ["CA_ende"]);
  assert.deepEqual(betrieb.elEnden, []);
});

test("Frist-Ende: ein Anruf ohne EL-Konversation und ohne Auflegeweg endet, ohne dass eine EL-Konversation geloescht wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true, ohneKonversation: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.row.status === "failed" });
  assert.deepEqual(betrieb.elEnden, []);
  assert.equal(betrieb.row.status, "failed");
});

test("Frist-Ende: ein EL-Anruf, den der EL-Weg selbst auflegt, wird genau einmal ueber ihn beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true, unbeantwortet: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.elEnden.length >= 1 && betrieb.row.status === "failed" });
  assert.deepEqual(betrieb.elEnden, ["call_ende"]);
  assert.equal(betrieb.row.status, "failed");
});

test("Frist-Ende: ohne verdrahtetes EL-Ende endet der Anruf ohne Weg zum Netz trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.row.status === "failed", elEndeVerdrahtet: false });
  assert.equal(betrieb.row.status, "failed");
});

const LANGE_HER_MS = 900000;

function neuerAnruf(id, tenantId, startedMsAgo = RECENTLY_STARTED_MS) {
  return {
    id,
    tenantId,
    status: "active",
    provider: "telnyx",
    twilioSid: `CA_${id}`,
    direction: "inbound",
    startedAt: new Date(Date.now() - startedMsAgo).toISOString(),
    maxDurationS: MAX_DURATION_S,
  };
}

function lesefehlerHarness({ lese, storeErgaenzung = {}, calls = [neuerAnruf("call_lf", "tenant_lf")] }) {
  const [call] = calls;
  const order = [];
  let settleBill;
  const billed = new Promise((resolve) => {
    settleBill = resolve;
  });
  const store = {
    bewachteAnrufe: () => [],
    leseCall: lese(call),
    leseCallUngebunden: async () => call,
    attachActiveCall: async () => call,
    setCallEndedAt: (_id, status) => {
      order.push("setCallEndedAt");
      call.status = status;
      return call;
    },
    recordFailureReason: (_id, reason) => {
      order.push("recordFailureReason");
      call.failureReason ??= reason;
    },
    ...storeErgaenzung,
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => {
      order.push("bill");
      settleBill();
    },
    releaseReserve: () => {},
    auflegen: auflegenUeber(() => ({
      async endCall() {
        order.push("endCall");
      },
    })),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  return { lifecycle, call, order, billed, store };
}

test("Hoechstdauer: ist der Anruf in der Datenbank nicht mehr aktiv, wird nicht aufgelegt und nichts beendet", async () => {
  const harness = lesefehlerHarness({ lese: () => async () => null });
  await harness.lifecycle.terminateExpiredCall(harness.call);
  assert.deepEqual(harness.order, []);
  assert.equal(harness.call.status, "active");
});

test("Neustart: ohne faellige Frist beendet der Lauf nichts, auch keinen Anruf, den dieser Prozess fuer abgelaufen haelt", async () => {
  const beendet = [];
  const lauf = makeFristenLauf({
    store: { faelligeFristen: async () => [] },
    beende: async (call) => beendet.push(call.id),
    abgelaufeneHier: () => [neuerAnruf("call_abgelaufen", "tenant_1", LANGE_HER_MS)],
    limitJeMandant: 5,
    leaseMs: TAKT_MS,
  });
  await lauf.takt();
  assert.deepEqual(beendet, []);
});

test("Hoechstdauer-Frist: die Wiederanbindung schreibt die Restzeit als Frist", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
  const geschrieben = [];
  const harness = makeHarness({ storeErgaenzung: { setzeHoechstdauerFrist: async (frist) => void geschrieben.push(frist) } });
  const ergebnis = await harness.lifecycle.reattachActiveCall(harness.call.id);
  assert.equal(ergebnis.call?.id, harness.call.id);
  assert.deepEqual(geschrieben, [{ callId: "call_ie2", tenantId: BOOTSTRAP_TENANT_ID, faelligAt: "2031-01-01T00:02:30.000Z" }]);
});

const WIEDERANBINDUNG_IM_GESPRAECH = [
  { fall: "60 min Hoechstdauer, vor 35 min abgehoben", abgehoben: "2030-12-31T23:25:00.000Z", maxDurationS: 3600, endetUm: "2031-01-01T00:25:00.000Z" },
  { fall: "60 min Hoechstdauer, vor 20 min abgehoben", abgehoben: "2030-12-31T23:40:00.000Z", maxDurationS: 3600, endetUm: "2031-01-01T00:40:00.000Z" },
  { fall: "ohne eigene Hoechstdauer (2 h), vor 90 min abgehoben", abgehoben: "2030-12-31T22:30:00.000Z", maxDurationS: null, endetUm: "2031-01-01T00:30:00.000Z" },
];

for (const { fall, abgehoben, maxDurationS, endetUm } of WIEDERANBINDUNG_IM_GESPRAECH) {
  test(`Wiederanbindung im laufenden Gespraech: die Frist bleibt Abheben plus Hoechstdauer, die schon gelaufene Zeit zaehlt nur einmal (${fall})`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
    const geschrieben = [];
    const harness = makeHarness({ storeErgaenzung: { setzeHoechstdauerFrist: async (frist) => void geschrieben.push(frist) } });
    Object.assign(harness.call, { startedAt: abgehoben, answeredAt: abgehoben, maxDurationS });
    await harness.lifecycle.reattachActiveCall(harness.call.id);
    assert.equal(harness.call.status, "active");
    assert.deepEqual(geschrieben.map((frist) => frist.faelligAt), [endetUm]);
  });
}

function hoechstdauerLauf(harness) {
  const { call } = harness;
  return makeFristenLauf({
    store: {
      faelligeFristen: async () => [{ callId: call.id, tenantId: call.tenantId, versuche: 1 }],
      leseCallUngebunden: harness.store.leseCallUngebunden,
      attachActiveCall: harness.store.attachActiveCall,
    },
    beende: harness.lifecycle.terminateExpiredCall,
    limitJeMandant: 5,
    leaseMs: TAKT_MS,
  });
}

test("Hoechstdauer: ist der Anruf beim Beenden nicht lesbar, bleibt er aktiv, und der naechste Takt des Fristenlaufs beendet ihn", async () => {
  let kaputt = true;
  const harness = lesefehlerHarness({
    lese: (call) => async () => {
      if (kaputt) throw new Error("Datenbank nicht erreichbar");
      return call;
    },
  });
  const lauf = hoechstdauerLauf(harness);
  await lauf.takt();
  assert.equal(harness.call.status, "active", "ein Lesefehler gibt den Anruf nicht frei");
  assert.deepEqual(harness.order, [], "nicht aufgelegt, nicht beendet, nicht abgerechnet");
  kaputt = false;
  await lauf.takt();
  assert.equal(harness.call.status, "completed");
});

test("IE2-Hoechstdauer: beendet das Auflegen den Anruf schon, steht der Grund der Hoechstdauer beim ersten beendeten Stand fest", async () => {
  const grundBeimEnde = [];
  const harness = makeHarness();
  const { call } = harness;
  call.provider = "elevenlabs";
  call.costProfile = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
  call.twilioSid = "";
  call.elevenlabsConversationId = "conv_ie2_hoechstdauer";
  call.direction = "outbound";
  const lifecycle = makeCallLifecycle({
    store: harness.store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => {},
    releaseReserve: () => {},
    auflegen: auflegenUeber(() => ({ async endCall() {} })),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    endActiveCall: async () => {
      grundBeimEnde.push(call.failureReason ?? null);
      harness.store.setCallEndedAt(call.id, "completed", new Date().toISOString());
    },
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  await lifecycle.terminateExpiredCall(call);
  assert.deepEqual(grundBeimEnde, [CAP_FAILURE_REASON]);
  assert.equal(call.failureReason, CAP_FAILURE_REASON);
});

test("6579: hat ein anderer Prozess den Anruf schon beendet, wird nicht aufgelegt und nichts beendet", async () => {
  const gelesen = neuerAnruf("call_lf", "tenant_lf", LANGE_HER_MS);
  const harness = lesefehlerHarness({
    lese: () => async () => gelesen,
    storeErgaenzung: { anrufHierBewacht: () => false, attachActiveCall: async () => null },
  });
  await harness.lifecycle.terminateExpiredCall(gelesen);
  assert.deepEqual(harness.order, []);
});

test("6759: ohne Auflegeweg steht der Kappungsgrund schon am Anruf, wenn die EL-Konversation geloescht wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.elEnden.length >= 1 });
  assert.deepEqual(betrieb.gruendeBeimLoeschen, ["max-duration-cap"]);
});

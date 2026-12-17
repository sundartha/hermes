import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { makeCallLifecycle } from "../../src/telephony/call-lifecycle.ts";
import { makeFristenLauf } from "../../src/telephony/fristen-lauf.ts";
import { terminateAndBillCall, hangUpAction, billThunk } from "../../src/telephony/call-termination.ts";
import { reattachActiveCall as reattachActiveCallCore } from "../../src/telephony/reattach.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { cappedEndedAtMs, classifyCallTime } from "../../src/store/state-ops.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { warteBis } from "../pg-helpers.js";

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
  const order = [];
  const capTimers = [];
  let settleBill;
  const billed = new Promise((resolve) => {
    settleBill = resolve;
  });
  const store = {
    load: () => ({ calls: [call] }),
    getCall: (id) => (id === call.id ? call : null),
    attachActiveCall: async (id) => (id === call.id ? call : null),
    setCallEndedAt: (id, status, endedAtIso) => {
      order.push("setCallEndedAt");
      call.status = status;
      call.endedAt = endedAtIso;
    },
    recordFailureReason: (id, reason) => {
      order.push("recordFailureReason");
      if (!call.failureReason) call.failureReason = reason;
    },
    activeCallsFor: () => [],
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
    voiceControl: () => ({
      async endCall() {
        order.push("endCall");
      },
    }),
    terminateAndBillCall,
    hangUpAction,
    billThunk,
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  return { lifecycle, call, order, capTimers, billed, store };
}

async function withCapturedCapTimers(harness, body) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    harness.capTimers.push({ fn, ms });
    return { unref() {} };
  };
  try {
    await body();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

test("IE2-5: armMaxDurationTimer stellt nirgends einen Takt im Prozess", async () => {
  const harness = makeHarness();
  const { call } = harness;
  await withCapturedCapTimers(harness, async () => {
    harness.lifecycle.armMaxDurationTimer(call, call.twilioSid);
  });
  assert.deepEqual(harness.capTimers, [], "der Max-Dauer-Cap steht als Frist in der Datenbank, nicht als Timer im Prozess");
  assert.equal(call.status, "active", "nichts terminalisiert");
});

test("IE2-6: erfolgreicher Re-Attach stellt keinen Takt im Prozess (die pg-Spiegel-Luecke deckt der Fristenlauf)", async () => {
  const harness = makeHarness();
  const { call } = harness;
  let result;
  await withCapturedCapTimers(harness, async () => {
    result = await harness.lifecycle.reattachActiveCall(call.id);
  });
  assert.equal(result.call?.id, call.id, "der Anruf ist wieder im Spiegel");
  assert.deepEqual(harness.capTimers, [], "das wiedergefundene Leg bekommt keinen Timer im Prozess");
});

const GEWAEHLT_VOR_1900_S_MS = 1_900_000;
const GEWAEHLT_VOR_7230_S_MS = 7_230_000;
const GEWAEHLT_VOR_7900_S_MS = 7_900_000;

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

test("Zombie-Einordnung: ohne eigene Hoechstdauer zaehlt sie ab 7200 s, 30 s danach completed, 700 s danach failed", async () => {
  for (const [vorMs, endstatus] of [[GEWAEHLT_VOR_7230_S_MS, "completed"], [GEWAEHLT_VOR_7900_S_MS, "failed"]]) {
    const { lifecycle, call, billed } = nieAbgehoben(vorMs);
    await lifecycle.terminateExpiredCall(call);
    await billed;
    assert.equal(call.status, endstatus, `gewaehlt vor ${vorMs / 1000} s`);
  }
});

test("IE2-8: doppelte Armierung desselben Anrufs stellt keinen Timer im Prozess (kein Timer-Leck)", async () => {
  const harness = makeHarness();
  const { call } = harness;
  await withCapturedCapTimers(harness, async () => {
    harness.lifecycle.armMaxDurationTimer(call, call.twilioSid);
    harness.lifecycle.armMaxDurationTimer(call, call.twilioSid);
  });
  assert.deepEqual(harness.capTimers, [], "kein Timer im Prozess");
});

function fristHarness(setzeHoechstdauerFrist) {
  const call = { id: "call_frist", tenantId: "tenant_frist", status: "active", twilioSid: "CA_frist", maxDurationS: 90 };
  const store = {
    load: () => ({ calls: [call] }),
    getCall: () => call,
    setzeHoechstdauerFrist,
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => {},
    releaseReserve: () => {},
    voiceControl: () => ({}),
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

test("Frist beim Anrufstart: scheitert das Schreiben, steht der Fehler mit Anruf-ID im Log und der Anrufstart laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { lifecycle, call } = fristHarness(() => Promise.reject(new Error("schreiben verweigert")));
  lifecycle.armMaxDurationTimer(call, call.twilioSid);
  await warteBis(t, { quellen: [aenderungen] }, () => zeilen.some((zeile) => zeile.startsWith("[fristen]")));
  assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("[fristen]")), ["[fristen] Hoechstdauer-Frist schreiben fehlgeschlagen: call_frist Error: schreiben verweigert"]);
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
  return { row, hangups: [], rechnungen: [], elEnden: [], elFehler: false, aenderungen: new EventEmitter() };
}

function fristProzess(betrieb, { elEndeVerdrahtet = true } = {}) {
  const spiegel = [];
  const melde = () => betrieb.aenderungen.emit("aenderung");
  const store = {
    load: () => ({ calls: spiegel }),
    getCall: (id) => spiegel.find((call) => call.id === id) ?? null,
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
    },
    recordFailureReason: (id, reason) => {
      spiegel.find((eintrag) => eintrag.id === id).failureReason = reason;
      if (!betrieb.row.failureReason) Object.assign(betrieb.row, { failureReason: reason });
      melde();
    },
    activeCallsFor: () => [],
  };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: (call) => {
      betrieb.rechnungen.push(call.id);
      melde();
    },
    releaseReserve: () => {},
    voiceControl: () => ({
      async endCall(sid) {
        betrieb.hangups.push(sid);
        melde();
      },
    }),
    terminateAndBillCall,
    hangUpAction,
    billThunk,
    endActiveCall: elEndeVerdrahtet
      ? async (id) => {
          betrieb.elEnden.push(id);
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

test("Frist-Ende: ein abgelaufener Anruf endet als failed mit dem Kappungsgrund, einmal aufgelegt, einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb();
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.row.status === "failed" && betrieb.hangups.length >= 1 && betrieb.rechnungen.length >= 1 });
  assert.equal(betrieb.row.status, "failed");
  assert.equal(betrieb.row.failureReason, "max-duration-cap");
  assert.deepEqual(betrieb.hangups, ["CA_ende"]);
  assert.deepEqual(betrieb.rechnungen, ["call_ende"]);
});

test("Frist-Ende: hat der Lauf eines anderen Prozesses den Anruf beendet, loest der Timer des Besitzers keinen zweiten Hangup und keine zweite Abrechnung aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb();
  const besitzer = fristProzess(betrieb);
  const call = await besitzer.store.attachActiveCall("call_ende");
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.rechnungen.length >= 1 });
  await besitzer.lifecycle.terminateExpiredCall(call);
  await new Promise((fertig) => setImmediate(fertig));
  assert.deepEqual(betrieb.hangups, ["CA_ende"]);
  assert.deepEqual(betrieb.rechnungen, ["call_ende"]);
});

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

test("Frist-Ende: scheitert das Loeschen der EL-Konversation, steht der Fehler mit Anruf-ID im Log und der Anruf endet trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  betrieb.elFehler = true;
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    betrieb.aenderungen.emit("aenderung");
  });
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.row.status === "failed" && zeilen.some((zeile) => zeile.startsWith("[fristen]")) });
  assert.equal(betrieb.row.status, "failed");
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("[fristen]")),
    ["[fristen] EL-Konversation loeschen fehlgeschlagen: call_ende el weg"],
  );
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

test("Frist-Ende: hat ein anderer Prozess den Anruf beendet, steht er beim Besitzer nicht mehr als aktiv und es gab genau einen Hangup", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb();
  const besitzer = fristProzess(betrieb);
  const call = await besitzer.store.attachActiveCall("call_ende");
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.rechnungen.length >= 1 });
  await besitzer.lifecycle.terminateExpiredCall(call);
  assert.notEqual(besitzer.store.getCall("call_ende").status, "active");
  assert.equal(betrieb.hangups.length, 1);
});

test("Frist-Ende: hat ein anderer Prozess den Anruf beendet, stehen beim Besitzer Endstatus, Kappungsgrund und Endezeit, die Datenbankzeile bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb();
  const besitzer = fristProzess(betrieb);
  const call = await besitzer.store.attachActiveCall("call_ende");
  await fristAbgelaufen(t, betrieb, { bedingung: () => betrieb.rechnungen.length >= 1 });
  const zeile = { ...betrieb.row };
  const vorher = Date.now();
  await besitzer.lifecycle.terminateExpiredCall(call);
  const spiegel = besitzer.store.getCall("call_ende");
  assert.equal(spiegel.status, "failed");
  assert.equal(spiegel.failureReason, "max-duration-cap");
  assert.ok(Date.parse(spiegel.endedAt) >= vorher, spiegel.endedAt);
  assert.deepEqual(betrieb.row, zeile);
  assert.deepEqual(betrieb.rechnungen, ["call_ende"]);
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
  const capTimers = [];
  let settleBill;
  const billed = new Promise((resolve) => {
    settleBill = resolve;
  });
  const store = {
    load: () => ({ calls: [], tenants: [] }),
    getCall: () => call,
    leseCall: lese(call),
    attachActiveCall: async () => call,
    setCallEndedAt: (_id, status) => {
      order.push("setCallEndedAt");
      call.status = status;
    },
    recordFailureReason: (_id, reason) => {
      order.push("recordFailureReason");
      call.failureReason ??= reason;
    },
    activeCallsFor: () => [],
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
    voiceControl: () => ({
      async endCall() {
        order.push("endCall");
      },
    }),
    terminateAndBillCall,
    hangUpAction,
    billThunk,
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
  });
  return { lifecycle, call, order, capTimers, billed, store };
}

async function mitErfasstenFristenUndFehlern(harness, body) {
  const echtesError = console.error;
  const fehlerzeilen = [];
  console.error = (...teile) => fehlerzeilen.push(teile.join(" "));
  try {
    await withCapturedCapTimers(harness, () => body(fehlerzeilen));
  } finally {
    console.error = echtesError;
  }
}

test("Hoechstdauer: wirft der Leser, bleibt der Anruf aktiv und der Prozess plant keinen eigenen neuen Versuch", async () => {
  let versuche = 0;
  const harness = lesefehlerHarness({
    lese: (call) => async () => {
      versuche += 1;
      if (versuche === 1) throw new Error("Datenbank nicht erreichbar");
      return call;
    },
  });
  await mitErfasstenFristenUndFehlern(harness, async (fehlerzeilen) => {
    await harness.lifecycle.terminateExpiredCall(harness.call);
    assert.equal(harness.call.status, "active", "ein Lesefehler gibt den Anruf nicht frei");
    assert.deepEqual(harness.order, [], "nichts beendet, nichts gebucht");
    assert.deepEqual(harness.capTimers, [], "kein Timer im Prozess");
    assert.equal(fehlerzeilen.length, 1);
    assert.equal(fehlerzeilen[0], "[max-duration] Anruf nicht lesbar: call_lf Datenbank nicht erreichbar");
    await harness.lifecycle.terminateExpiredCall(harness.call);
    await harness.billed;
  });
  assert.equal(harness.call.status, "completed", "ein weiterer Aufruf des Laufs beendet den Anruf");
  assert.equal(versuche, 2);
});

test("Hoechstdauer: liest der Leser den Anruf als nicht aktiv, endet die Frist still ohne neuen Versuch", async () => {
  const harness = lesefehlerHarness({ lese: () => async () => null });
  await mitErfasstenFristenUndFehlern(harness, async (fehlerzeilen) => {
    await harness.lifecycle.terminateExpiredCall(harness.call);
    assert.deepEqual(harness.capTimers, [], "kein neuer Versuch");
    assert.deepEqual(fehlerzeilen, []);
  });
  assert.deepEqual(harness.order, []);
  assert.equal(harness.call.status, "active");
});

function neustartHarness() {
  const alleAnrufe = [neuerAnruf("call_t1", "tenant_1"), neuerAnruf("call_t2", "tenant_2", LANGE_HER_MS)];
  return lesefehlerHarness({
    lese: () => async () => null,
    calls: alleAnrufe,
    storeErgaenzung: { load: () => ({ calls: alleAnrufe }) },
  });
}

function neustartLauf(harness, { faellig }) {
  const alleAnrufe = harness.store.load().calls;
  const anruf = (id) => alleAnrufe.find((call) => call.id === id);
  const beendet = [];
  const beende = (art, status) => async (call) => {
    beendet.push([art, call.id]);
    anruf(call.id).status = status;
  };
  const lauf = makeFristenLauf({
    store: {
      faelligeFristen: async ({ art }) => {
        if (!faellig[art]) throw new Error("Start ohne Datenbank");
        return faellig[art].map((callId) => ({ callId, tenantId: anruf(callId).tenantId, versuche: 1 }));
      },
      getCall: anruf,
      attachActiveCall: async (id) => anruf(id),
    },
    beende: beende("hoechstdauer", "failed"),
    abgelaufeneHier: harness.lifecycle.abgelaufeneAktive,
    limitJeMandant: 5,
    leaseMs: TAKT_MS,
  });
  return { lauf, beendet };
}

test("Neustart: ein Lesefehler im Lauf beendet nach dem zweiten Takt den abgelaufenen Anruf dieses Prozesses, den laufenden nie", async () => {
  const harness = neustartHarness();
  const { lauf, beendet } = neustartLauf(harness, { faellig: {} });
  await mitErfasstenFristenUndFehlern(harness, async (fehlerzeilen) => {
    await lauf.takt();
    assert.deepEqual(beendet, [], "ein einzelner Lesefehler beendet keinen Anruf");
    await lauf.takt();
    assert.match(fehlerzeilen.join("\n"), /Start ohne Datenbank/);
  });
  assert.deepEqual(beendet, [["hoechstdauer", "call_t2"]]);
  assert.deepEqual(harness.capTimers, []);
});

test("Neustart: ohne faellige Frist beendet der Lauf nichts, schreibt keine Logzeile und stellt keinen Timer", async (t) => {
  const harness = neustartHarness();
  const { lauf, beendet } = neustartLauf(harness, { faellig: { hoechstdauer: [] } });
  const zeilen = [];
  t.mock.method(console, "log", (...args) => {
    zeilen.push(args.join(" "));
  });
  await mitErfasstenFristenUndFehlern(harness, async () => {
    await lauf.takt();
  });
  assert.deepEqual(zeilen, []);
  assert.deepEqual(beendet, []);
  assert.deepEqual(harness.capTimers, []);
});

const GNADE_MS = 45_000;
const NACH_7200_S_UND_GNADENFRIST = "2031-01-01T02:00:45.000Z";

function reserveHarness(setzeReserveFrist, { maxDurationS = 90 } = {}) {
  const call = { id: "call_rf", tenantId: "tenant_rf", status: "active", twilioSid: "CA_rf", maxDurationS };
  const freigaben = [];
  const store = { load: () => ({ calls: [call] }), getCall: () => call, setzeReserveFrist };
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {}, reserveReleaseGraceMs: GNADE_MS }),
    finishCall: () => {},
    releaseReserve: (angefragt) => void freigaben.push(angefragt),
    voiceControl: () => ({}),
  });
  return { lifecycle, call, freigaben };
}

test("Reserve-Frist beim Anrufstart: armReserveReleaseTimer schreibt Anruf, Mandant und Jetzt plus Hoechstdauer plus Gnadenfrist", (t) => {
  const geschrieben = [];
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
  const { lifecycle, call } = reserveHarness(async (frist) => void geschrieben.push(frist));
  lifecycle.armReserveReleaseTimer(call);
  assert.deepEqual(geschrieben, [{ callId: "call_rf", tenantId: "tenant_rf", faelligAt: "2031-01-01T00:02:15.000Z" }]);
});

test("Reserve-Frist beim Anrufstart: ein Anruf ohne eigene Hoechstdauer bekommt die Kappung als Hoechstdauer", (t) => {
  const geschrieben = [];
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
  const { lifecycle, call } = reserveHarness(async (frist) => void geschrieben.push(frist), { maxDurationS: 0 });
  lifecycle.armReserveReleaseTimer(call);
  assert.deepEqual(geschrieben, [{ callId: "call_rf", tenantId: "tenant_rf", faelligAt: NACH_7200_S_UND_GNADENFRIST }]);
});

test("Reserve-Frist beim Anrufstart: scheitert das Schreiben, steht der Fehler mit Anruf-ID im Log und der Timer bleibt gestellt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { lifecycle, call, freigaben } = reserveHarness(() => Promise.reject(new Error("schreiben verweigert")));
  lifecycle.armReserveReleaseTimer(call);
  await warteBis(t, { quellen: [aenderungen] }, () => zeilen.some((zeile) => zeile.startsWith("[fristen]")));
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("[fristen]")),
    ["[fristen] Reserve-Frist schreiben fehlgeschlagen: call_rf Error: schreiben verweigert"],
  );
  t.mock.timers.tick(90_000 + GNADE_MS);
  assert.deepEqual(freigaben, []);
});

test("Reserve-Frist beim Anrufstart: ohne Schreib-Methode am Speicher laeuft der Timer wie bisher", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { lifecycle, call, freigaben } = reserveHarness(undefined);
  lifecycle.armReserveReleaseTimer(call);
  t.mock.timers.tick(90_000 + GNADE_MS);
  assert.deepEqual(freigaben, []);
});

test("Reserve-Frist beim Anrufstart: die Freigabe nach Ablauf bekommt den aktuellen Stand des Anrufs aus dem Speicher", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { lifecycle, call, freigaben } = reserveHarness(undefined);
  lifecycle.armReserveReleaseTimer({ ...call, status: "ringing" });
  t.mock.timers.tick(90_000 + GNADE_MS);
  assert.deepEqual(freigaben, []);
});

test("Hoechstdauer-Frist: der Anrufstart stellt keinen Timer im Prozess, die Hoechstdauer steht nur als Frist", async () => {
  const geschrieben = [];
  const harness = makeHarness({ storeErgaenzung: { setzeHoechstdauerFrist: async (frist) => void geschrieben.push(frist) } });
  await withCapturedCapTimers(harness, async () => {
    harness.lifecycle.armMaxDurationTimer(harness.call, harness.call.twilioSid);
  });
  assert.deepEqual(harness.capTimers, []);
  assert.equal(geschrieben.length, 1);
  assert.equal(harness.call.status, "active");
});

test("Hoechstdauer-Frist: die Wiederanbindung schreibt die Restzeit als Frist und stellt keinen Timer im Prozess", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2031-01-01T00:00:00.000Z") });
  const geschrieben = [];
  const harness = makeHarness({ storeErgaenzung: { setzeHoechstdauerFrist: async (frist) => void geschrieben.push(frist) } });
  let ergebnis;
  await withCapturedCapTimers(harness, async () => {
    ergebnis = await harness.lifecycle.reattachActiveCall(harness.call.id);
  });
  assert.equal(ergebnis.call?.id, harness.call.id);
  assert.deepEqual(harness.capTimers, []);
  assert.deepEqual(geschrieben, [{ callId: "call_ie2", tenantId: BOOTSTRAP_TENANT_ID, faelligAt: "2031-01-01T00:02:30.000Z" }]);
});

function hoechstdauerLauf(harness) {
  const { call } = harness;
  const lauf = makeFristenLauf({
    store: {
      faelligeFristen: async () => [{ callId: call.id, tenantId: call.tenantId, versuche: 1 }],
      getCall: harness.store.getCall,
      attachActiveCall: harness.store.attachActiveCall,
    },
    beende: harness.lifecycle.terminateExpiredCall,
    limitJeMandant: 5,
    leaseMs: TAKT_MS,
  });
  return { lauf };
}

test("Hoechstdauer: wirft der Leser, plant der Prozess keinen neuen Versuch, der naechste Takt des Fristenlaufs beendet den Anruf", async () => {
  let versuche = 0;
  const harness = lesefehlerHarness({
    lese: (call) => async () => {
      versuche += 1;
      if (versuche === 1) throw new Error("Datenbank nicht erreichbar");
      return call;
    },
  });
  const { lauf } = hoechstdauerLauf(harness);
  await mitErfasstenFristenUndFehlern(harness, async (fehlerzeilen) => {
    assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 1, gelesen: true });
    assert.equal(harness.call.status, "active", "ein Lesefehler gibt den Anruf nicht frei");
    assert.deepEqual(harness.capTimers, [], "kein Timer im Prozess");
    assert.deepEqual(fehlerzeilen, ["[max-duration] Anruf nicht lesbar: call_lf Datenbank nicht erreichbar"]);
    assert.deepEqual(await lauf.takt(), { beendet: 1, offen: 0, gelesen: true });
  });
  assert.equal(harness.call.status, "completed");
  assert.equal(versuche, 2);
});

test("Frist-Ende: hat ein anderer Prozess den Anruf mit anderem Status und Grund beendet, behaelt der Spiegel des Besitzers die Werte der Datenbankzeile und die Pruefung fragt im Mandanten des Anrufs", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb();
  const besitzer = fristProzess(betrieb);
  const call = await besitzer.store.attachActiveCall("call_ende");
  const abfragen = [];
  besitzer.store.attachActiveCall = async (id, optionen) => {
    abfragen.push(optionen);
    Object.assign(betrieb.row, { status: "completed", endedAt: "2026-01-01T00:05:00.000Z", failureReason: "budget-exhausted" });
    Object.assign(call, betrieb.row);
    betrieb.aenderungen.emit("aenderung");
    return null;
  };
  await besitzer.lifecycle.terminateExpiredCall(call);
  await warteBis(t, { quellen: [betrieb.aenderungen] }, () => abfragen.length >= 1 && besitzer.store.getCall("call_ende")?.status === "completed");
  assert.deepEqual(abfragen, [{ mandant: "tenant_ende" }]);
  const spiegel = besitzer.store.getCall("call_ende");
  assert.equal(spiegel.status, "completed");
  assert.equal(spiegel.endedAt, "2026-01-01T00:05:00.000Z");
  assert.equal(spiegel.failureReason, "budget-exhausted");
  assert.deepEqual(betrieb.hangups, []);
});

import { CAP_FAILURE_REASON } from "../../src/telephony/call-lifecycle.ts";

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
    voiceControl: () => ({ async endCall() {} }),
    terminateAndBillCall,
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

test("6579: nach zwei Lesefehlern beendet der Lauf nur den abgelaufenen laufenden Anruf, einen schon beendeten nie", async () => {
  const harness = neustartHarness();
  const { calls } = harness.store.load();
  calls.push({ ...neuerAnruf("call_fertig", "tenant_3", LANGE_HER_MS), status: "completed" });
  const { lauf, beendet } = neustartLauf(harness, { faellig: {} });
  await mitErfasstenFristenUndFehlern(harness, async () => {
    await lauf.takt();
    await lauf.takt();
  });
  assert.deepEqual(beendet, [["hoechstdauer", "call_t2"]]);
});

test("6579: kennt der Prozess den in der Datenbank beendeten Anruf nicht mehr, schreibt die Hoechstdauer nichts und meldet keinen Fehler", async () => {
  const gelesen = neuerAnruf("call_lf", "tenant_lf", LANGE_HER_MS);
  const harness = lesefehlerHarness({
    lese: () => async () => gelesen,
    storeErgaenzung: { getCall: () => null, attachActiveCall: async () => null },
  });
  await mitErfasstenFristenUndFehlern(harness, async (fehlerzeilen) => {
    await harness.lifecycle.terminateExpiredCall(gelesen);
    assert.deepEqual(fehlerzeilen, []);
  });
  assert.deepEqual(harness.order, []);
});

test("6759: ohne Auflegeweg steht der Kappungsgrund schon am Anruf, wenn die EL-Konversation geloescht wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = fristBetrieb({ el: true, ohneCarrier: true });
  const grundBeimLoeschen = [];
  betrieb.elEnden.push = () => grundBeimLoeschen.push(betrieb.row.failureReason);
  await fristAbgelaufen(t, betrieb, { bedingung: () => grundBeimLoeschen.length >= 1 });
  assert.deepEqual(grundBeimLoeschen, [CAP_FAILURE_REASON]);
});

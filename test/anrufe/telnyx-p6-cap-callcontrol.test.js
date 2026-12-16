import { test } from "node:test";
import assert from "node:assert/strict";
import * as beenden from "../../src/telephony/call-termination.ts";
import { reattachActiveCall } from "../../src/telephony/reattach.ts";

const { hangUpAction } = beenden;
const MAX_DURATION_S = 180;
const SECONDS_60 = 60;
const SECONDS_400 = 400;
const MS_PER_S = 1000;

function voiceControlSpy() {
  const calls = [];
  function voiceControl(provider) {
    return {
      async endCall(sid) {
        calls.push({ op: "endCall", provider, arg: sid });
      },
      async endCallViaCallControl(callControlId) {
        calls.push({ op: "endCallViaCallControl", provider, arg: callControlId });
      },
    };
  }
  voiceControl.calls = calls;
  return voiceControl;
}

test("T1: callControlId gesetzt -> Thunk ruft endCallViaCallControl, NIE endCall", async () => {
  const spy = voiceControlSpy();
  const thunk = hangUpAction(spy, { provider: "telnyx", callControlId: "cc_1" }, null);

  assert.equal(typeof thunk, "function");
  await thunk();

  assert.deepEqual(spy.calls, [{ op: "endCallViaCallControl", provider: "telnyx", arg: "cc_1" }]);
});

test("T2: callControlId UND providerCallSid gesetzt -> callControlId gewinnt (Praezedenz)", async () => {
  const spy = voiceControlSpy();
  const thunk = hangUpAction(spy, { provider: "telnyx", callControlId: "cc_1" }, "CA_ignored");
  await thunk();

  assert.deepEqual(
    spy.calls,
    [{ op: "endCallViaCallControl", provider: "telnyx", arg: "cc_1" }],
    "endCall darf bei vorhandener callControlId NIE getroffen werden",
  );
});

test("T3: kein callControlId, providerCallSid gesetzt -> Thunk ruft endCall (TeXML byte-identisch)", async () => {
  const spy = voiceControlSpy();
  const thunk = hangUpAction(spy, { provider: "telnyx" }, "CA_x");
  await thunk();

  assert.deepEqual(spy.calls, [{ op: "endCall", provider: "telnyx", arg: "CA_x" }]);
});

test("T4: weder callControlId noch providerCallSid -> null (Hangup wird fail-safe uebersprungen)", () => {
  const spy = voiceControlSpy();
  const thunk = hangUpAction(spy, { provider: "telnyx" }, null);

  assert.equal(thunk, null);
  assert.equal(spy.calls.length, 0);
});

const activeCallControlCall = (secondsAgo) => ({
  id: "reattach_cc",
  twilioSid: null,
  callControlId: "cc_r",
  status: "active",
  answeredAt: new Date(Date.now() - secondsAgo * MS_PER_S).toISOString(),
  startedAt: null,
  maxDurationS: null,
});

function makeReattachDeps(attachResult) {
  const calls = { terminate: [], schedule: [] };
  const deps = {
    attachActiveCall: async () => attachResult,
    maxCallDurationS: MAX_DURATION_S,
    terminateCappedCall: async (callId, providerCallSid, status) => {
      calls.terminate.push({ callId, providerCallSid, status });
    },
    scheduleMaxDurationEnd: (call, providerCallSid, ms) => {
      calls.schedule.push({ callId: call.id, providerCallSid, ms });
    },
    budgetAxisFor: () => null,
    terminateOverBudgetCall: async () => {},
  };
  return { deps, calls };
}

test("T5a: reattach Ueberzeit-Fixture (callControlId, twilioSid null) -> terminateCappedCall(id, null, 'failed')", async () => {
  const call = activeCallControlCall(SECONDS_400);
  const { deps, calls } = makeReattachDeps(call);

  const result = await reattachActiveCall("reattach_cc", deps);

  assert.deepEqual(result, { call: null, logUnknown: false });
  assert.equal(calls.terminate.length, 1);
  assert.deepEqual(calls.terminate[0], {
    callId: "reattach_cc",
    providerCallSid: null,
    status: "failed",
  });
  assert.equal(calls.schedule.length, 0);
});

test("T5b: reattach Aktiv-Restzeit-Fixture (callControlId, twilioSid null) -> scheduleMaxDurationEnd(call, null, ms>0)", async () => {
  const call = activeCallControlCall(SECONDS_60);
  const { deps, calls } = makeReattachDeps(call);

  const result = await reattachActiveCall("reattach_cc", deps);

  assert.deepEqual(result, { call });
  assert.equal(calls.terminate.length, 0);
  assert.equal(calls.schedule.length, 1);
  assert.equal(calls.schedule[0].callId, "reattach_cc");
  assert.equal(calls.schedule[0].providerCallSid, null);
  assert.ok(calls.schedule[0].ms > 0 && calls.schedule[0].ms <= MAX_DURATION_S * MS_PER_S);
});

function steuerungMitFehlern(fehlerJeZiel) {
  const aufgelegt = [];
  const legeAuf = async (ziel) => {
    aufgelegt.push(ziel);
    if (fehlerJeZiel[ziel]) throw fehlerJeZiel[ziel];
  };
  return { aufgelegt, endCall: legeAuf, endCallViaCallControl: legeAuf };
}

test("7219: scheitern beide Beine, legt hangUpAction trotzdem beide auf und wirft den Fehler des ersten Beins", async () => {
  const fehlerCallee = new Error("callee weg");
  const steuerung = steuerungMitFehlern({ cc_callee: fehlerCallee, cc_el: new Error("el weg") });
  const auflegen = hangUpAction(() => steuerung, { provider: "telnyx", callControlId: "cc_callee", elCallControlId: "cc_el" });
  await assert.rejects(auflegen(), (fehler) => fehler === fehlerCallee);
  assert.deepEqual(steuerung.aufgelegt, ["cc_callee", "cc_el"]);
});

test("7219: scheitert nur das zweite Bein, wirft hangUpAction dessen Fehler", async () => {
  const fehlerEl = new Error("el weg");
  const steuerung = steuerungMitFehlern({ cc_el: fehlerEl });
  const auflegen = hangUpAction(() => steuerung, { provider: "telnyx", callControlId: "cc_callee", elCallControlId: "cc_el" });
  await assert.rejects(auflegen(), (fehler) => fehler === fehlerEl);
  assert.deepEqual(steuerung.aufgelegt, ["cc_callee", "cc_el"]);
});

test("7219: scheitert das Auflegen ueber die Sid, wirft hangUpAction den Fehler des Anbieters", async () => {
  const fehlerSid = new Error("sid weg");
  const steuerung = steuerungMitFehlern({ CA_x: fehlerSid });
  await assert.rejects(hangUpAction(() => steuerung, { provider: "telnyx" }, "CA_x")(), (fehler) => fehler === fehlerSid);
  assert.deepEqual(steuerung.aufgelegt, ["CA_x"]);
});

const EIN_WEG_FEHLT = "src/telephony/call-termination.ts bietet legeAnrufAuf als einen Weg zum Auflegen an";

test("7219-K1: legeAnrufAuf legt jedes Bein genau einmal auf und wirft nicht, wenn der Anbieter beim ersten scheitert", async () => {
  assert.equal(typeof beenden.legeAnrufAuf, "function", EIN_WEG_FEHLT);
  const steuerung = steuerungMitFehlern({ cc_callee: new Error("callee weg") });
  await assert.doesNotReject(beenden.legeAnrufAuf({ steuerung, beine: ["cc_callee", "cc_el"] }));
  assert.deepEqual(steuerung.aufgelegt, ["cc_callee", "cc_el"]);
});

test("7219-K1: legeAnrufAuf legt ohne Bein ueber die Sid auf und wirft nicht, wenn der Anbieter scheitert", async () => {
  assert.equal(typeof beenden.legeAnrufAuf, "function", EIN_WEG_FEHLT);
  const steuerung = steuerungMitFehlern({ CA_x: new Error("sid weg") });
  await assert.doesNotReject(beenden.legeAnrufAuf({ steuerung, beine: [], sid: "CA_x" }));
  assert.deepEqual(steuerung.aufgelegt, ["CA_x"]);
});

test("7219-K1: legeAnrufAuf ruft den Anbieter ohne Bein und ohne Sid nicht auf", async () => {
  assert.equal(typeof beenden.legeAnrufAuf, "function", EIN_WEG_FEHLT);
  const steuerung = steuerungMitFehlern({});
  await assert.doesNotReject(beenden.legeAnrufAuf({ steuerung, beine: [], sid: null }));
  assert.deepEqual(steuerung.aufgelegt, []);
});

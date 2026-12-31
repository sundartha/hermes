import { test } from "node:test";
import assert from "node:assert/strict";
import { reattachActiveCall } from "../../src/anrufe/eingang.ts";

const MAX_DURATION_S = 180;
const SECONDS_60 = 60;
const SECONDS_400 = 400;
const MS_PER_S = 1000;

const activeCall = (secondsAgo) => ({
  id: "reattach_c1",
  twilioSid: "CA_reattach_c1",
  status: "active",
  answeredAt: new Date(Date.now() - secondsAgo * MS_PER_S).toISOString(),
  startedAt: null,
  maxDurationS: null,
});

function makeDeps(attachResult, { budgetAxis = null } = {}) {
  const calls = { terminate: [], schedule: [], overBudget: [] };
  const deps = {
    attachActiveCall: async () => attachResult,
    maxCallDurationS: MAX_DURATION_S,
    terminateCappedCall: async (callId, twilioSid, status) => {
      calls.terminate.push({ callId, twilioSid, status });
    },
    scheduleMaxDurationEnd: (call, twilioSid, ms) => {
      calls.schedule.push({ callId: call.id, twilioSid, ms });
    },
    budgetAxisFor: () => budgetAxis,
    terminateOverBudgetCall: async (callId, twilioSid) => {
      calls.overBudget.push({ callId, twilioSid });
    },
  };
  return { deps, calls };
}

test("reattachActiveCall: aktiv im Zeitfenster -> Call zurueck, Timer rearmed, KEIN Terminate", async () => {
  const call = activeCall(SECONDS_60);
  const { deps, calls } = makeDeps(call);

  const result = await reattachActiveCall("reattach_c1", deps);

  assert.deepEqual(result, { call }, "aktiver Call im Fenster wird zurueckgegeben");
  assert.equal(calls.terminate.length, 0, "kein Terminate im aktiven Fenster");
  assert.equal(calls.schedule.length, 1, "Timer wird genau einmal rearmed");
  assert.equal(calls.schedule[0].callId, "reattach_c1");
  assert.equal(calls.schedule[0].twilioSid, "CA_reattach_c1");
  assert.ok(
    calls.schedule[0].ms > 0 && calls.schedule[0].ms <= MAX_DURATION_S * MS_PER_S,
    `Rest-ms muss positiv und gekappt sein: ${calls.schedule[0].ms}`,
  );
});

test("reattachActiveCall: Ueberzeit -> terminalisiert (kein Reanimieren), Timer NICHT rearmed", async () => {
  const call = activeCall(SECONDS_400);
  const { deps, calls } = makeDeps(call);

  const result = await reattachActiveCall("reattach_c1", deps);

  assert.deepEqual(
    result,
    { call: null, logUnknown: false },
    "Ueber-Zeit-Leg wird NICHT reanimiert (logUnknown:false unterscheidet vom echten Unbekannt-Fall)",
  );
  assert.equal(calls.terminate.length, 1, "genau ein Terminate-Aufruf");
  assert.deepEqual(calls.terminate[0], {
    callId: "reattach_c1",
    twilioSid: "CA_reattach_c1",
    status: "failed",
  });
  assert.equal(calls.schedule.length, 0, "kein Timer-Rearm fuer ein bereits terminalisiertes Leg");
});

test("KS-P1b-7: aktiv im Zeitfenster, aber Geld-Achse sperrt -> terminalisiert statt reanimiert, KEIN Timer-Rearm", async () => {
  const call = activeCall(SECONDS_60);
  const { deps, calls } = makeDeps(call, { budgetAxis: "budget_tenant" });

  const result = await reattachActiveCall("reattach_c1", deps);

  assert.deepEqual(
    result,
    { call: null, logUnknown: false },
    "erschoepftes Guthaben ist KEIN Unbekannt-Fall: bereits terminalisiert+gebucht",
  );
  assert.equal(calls.overBudget.length, 1, "genau eine Geld-Terminalisierung");
  assert.deepEqual(calls.overBudget[0], { callId: "reattach_c1", twilioSid: "CA_reattach_c1" });
  assert.equal(calls.schedule.length, 0, "kein Rearm fuer ein Leg, das nicht mehr bezahlt ist");
  assert.equal(calls.terminate.length, 0, "die Zeit-Achse hat NICHT gegriffen (falscher Grund waere eine Luege am Record)");
});

test("KS-P1b-8: Ueberzeit UND erschoepftes Guthaben -> die Zeit-Achse gewinnt (genauerer Cap-Grund)", async () => {
  const call = activeCall(SECONDS_400);
  const { deps, calls } = makeDeps(call, { budgetAxis: "budget_tenant" });

  const result = await reattachActiveCall("reattach_c1", deps);

  assert.deepEqual(result, { call: null, logUnknown: false });
  assert.equal(calls.terminate.length, 1, "Zeit-Cap terminalisiert");
  assert.equal(calls.terminate[0].status, "failed");
  assert.equal(calls.overBudget.length, 0, "genau EINE Terminalisierung - kein zweiter Pfad");
  assert.equal(calls.schedule.length, 0);
});

function makeRaceDeps(attachResult) {
  const calls = { attach: 0, terminate: [], schedule: [] };
  const deps = {
    attachActiveCall: async () => {
      calls.attach++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return attachResult;
    },
    maxCallDurationS: MAX_DURATION_S,
    terminateCappedCall: async (callId, twilioSid, status) => {
      calls.terminate.push({ callId, twilioSid, status });
    },
    scheduleMaxDurationEnd: (call, twilioSid, ms) => {
      calls.schedule.push({ callId: call.id, twilioSid, ms });
    },
    budgetAxisFor: () => null,
    terminateOverBudgetCall: async () => {},
  };
  return { deps, calls };
}

test("reattachActiveCall RACE-1: zwei fast gleichzeitige Aufrufe fuer dieselbe callId teilen sich EINEN Lauf - genau EIN attachActiveCall, genau EIN Timer-Rearm", async () => {
  const call = activeCall(SECONDS_60);
  const { deps, calls } = makeRaceDeps(call);

  const [r1, r2] = await Promise.all([
    reattachActiveCall("reattach_c1", deps),
    reattachActiveCall("reattach_c1", deps),
  ]);

  assert.equal(calls.attach, 1, "attachActiveCall darf fuer den ueberlappenden Aufruf nur EINMAL laufen");
  assert.equal(calls.schedule.length, 1, "der Max-Dauer-Timer darf nur EINMAL armiert werden (kein Timer-Leak)");
  assert.equal(calls.terminate.length, 0);
  assert.deepEqual(r1, { call }, "beide Aufrufer bekommen dasselbe Ergebnis");
  assert.deepEqual(r2, { call });
});

test("reattachActiveCall RACE-1: unterschiedliche callIds laufen unabhaengig (kein Cross-Call-Merge)", async () => {
  const callA = { ...activeCall(SECONDS_60), id: "reattach_a", twilioSid: "CA_reattach_a" };
  const callB = { ...activeCall(SECONDS_60), id: "reattach_b", twilioSid: "CA_reattach_b" };
  const attachSpy = { calls: 0 };
  const scheduleCalls = [];
  const deps = {
    attachActiveCall: async (callId) => {
      attachSpy.calls++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return callId === "reattach_a" ? callA : callB;
    },
    maxCallDurationS: MAX_DURATION_S,
    terminateCappedCall: async () => {},
    scheduleMaxDurationEnd: (call, twilioSid, ms) => {
      scheduleCalls.push({ callId: call.id, twilioSid, ms });
    },
    budgetAxisFor: () => null,
    terminateOverBudgetCall: async () => {},
  };

  const [rA, rB] = await Promise.all([
    reattachActiveCall("reattach_a", deps),
    reattachActiveCall("reattach_b", deps),
  ]);

  assert.equal(attachSpy.calls, 2, "unterschiedliche callIds laufen je EIGENSTAENDIG (kein falsches Teilen)");
  assert.equal(scheduleCalls.length, 2);
  assert.deepEqual(rA, { call: callA });
  assert.deepEqual(rB, { call: callB });
});

test("reattachActiveCall: Endet der Anruf nach der ersten Wiederanbindung, bekommt der naechste Aufruf keinen laufenden Anruf mehr", async () => {
  const laufend = activeCall(SECONDS_60);
  const { deps } = makeDeps(laufend);
  assert.deepEqual(await reattachActiveCall("reattach_c1", deps), { call: laufend });

  const { deps: nachDemEnde } = makeDeps({ ...laufend, status: "completed" });
  assert.deepEqual(await reattachActiveCall("reattach_c1", nachDemEnde), { call: null, logUnknown: true });
});

const AKTIV = { id: "c1", twilioSid: "CA1", status: "active", answeredAt: new Date().toISOString(), startedAt: null, maxDurationS: null };

function abhaengigkeiten(angebunden) {
  const protokoll = [];
  return {
    protokoll,
    deps: {
      attachActiveCall: async () => {
        if (angebunden instanceof Error) throw angebunden;
        return angebunden;
      },
      maxCallDurationS: 180,
      terminateCappedCall: async () => protokoll.push("kappen"),
      scheduleMaxDurationEnd: (call, sid, rest) => protokoll.push(["planen", call.id, sid, rest > 0]),
      budgetAxisFor: () => null,
      terminateOverBudgetCall: async () => protokoll.push("budget"),
    },
  };
}

const REATTACH_TABELLE = [
  [null, { call: null, logUnknown: true }],
  [undefined, { call: null, logUnknown: true }],
  [{ ...AKTIV, status: "ended" }, { call: null, logUnknown: true }],
  [new Error("weg"), { call: null, logUnknown: false, fehlgeschlagen: true }],
];

for (const [angebunden, erwartet] of REATTACH_TABELLE) {
  test(`reattach: ${angebunden instanceof Error ? "Fehler" : JSON.stringify(angebunden?.status ?? angebunden)} ergibt ${JSON.stringify(erwartet)}`, async () => {
    const { deps, protokoll } = abhaengigkeiten(angebunden);
    assert.deepEqual(await reattachActiveCall("r-tabelle", deps), erwartet);
    assert.deepEqual(protokoll, []);
  });
}

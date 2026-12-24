import { test } from "node:test";
import assert from "node:assert/strict";
import {
  diagnosticRetentionGranted,
} from "../../src/anrufe/diagnostic-retention.ts";
import {
  purgeExpiredDiagnosticTranscripts,
  pruneOldData,
} from "../../src/store/state-ops.js";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { leseBestand, saeeBestand } from "../gemeinsam/pglite-bestand.js";

const OWN = "+491713920012";
const FOREIGN = "+491729999001";
const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();
const AT = "2026-01-01T00:00:00Z";

test("P2b-01: eigenes Ziel + Frist scharf + requested=true -> gewaehrt", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: true,
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    true,
  );
});

test("P2b-02: fremdes Ziel -> verweigert (Scope-Beweis)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: true,
      to: FOREIGN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

test("P2b-03: Tenant ohne privateNumber (ownNumber=null) -> verweigert", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: true,
      to: OWN,
      ownNumber: null,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

test("P2b-04: requested als String 'true' -> gewaehrt (GQ-P11: die Strenge sitzt jetzt auf der Ablehnungsseite)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: "true",
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    true,
  );
});

test("P2b-05: DIAGNOSTIC_RETENTION_DAYS=0 -> Feature aus, kein Flag wird gewaehrt", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: true,
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 0 },
    }),
    false,
  );
});

test("P2b-06: requested=undefined -> gewaehrt (GQ-P11: kein Modell-Opt-in mehr noetig)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: undefined,
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    true,
  );
});

test("GQ-P11-1: das Feld fehlt ganz im Objekt -> gewaehrt (der Kern der Phase)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    true,
  );
});

test("GQ-P11-2: requested=false -> verweigert (die Ablehnung wirkt)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: false,
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

test("GQ-P11-3: requested='false' (urlencoded) -> verweigert (die umgekehrte Falle)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: "false",
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

test("GQ-P11-4: requested=null -> gewaehrt (null ist kein Widerspruch)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      requested: null,
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    true,
  );
});

test("GQ-P11-5: fremdes Ziel OHNE requested -> verweigert (das Ziel-Gate traegt jetzt allein)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      to: FOREIGN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

test("GQ-P11-6: Frist 0 OHNE requested -> verweigert (Feature-Aus schlaegt den Default-Grant)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      to: OWN,
      ownNumber: OWN,
      privacy: { diagnosticRetentionDays: 0 },
    }),
    false,
  );
});

test("GQ-P11-7: ownNumber='' (leer) -> verweigert (Boolean-Guard, kein '' === '' -Treffer)", () => {
  assert.equal(
    diagnosticRetentionGranted({
      to: "",
      ownNumber: "",
      privacy: { diagnosticRetentionDays: 7 },
    }),
    false,
  );
});

function makeFakeStore(call) {
  const purged = [];
  return {
    purged,
    withStoreLock: (fn) => fn(),
    releaseOutboundReserve: async () => {},
    save: () => {},
    addNotification: () => {},
    purgeTranscript: (id) => purged.push(id),
    tenantContext: () => ({ settings: { agentName: "Hermes" } }),
    recordUsageEventBestaetigt: async () => {},
    markSummarySmsSent: () => {},
    markBilled: () => {
      call.billedAt = new Date().toISOString();
    },
    markInboxEntry: () => {},
  };
}

function makeHarness({ call, summarizeCall, diagnosticRetentionDays = 7 }) {
  const config = {
    billing: { paymentEnabled: false, smsCostCents: 0 },
    privacy: { diagnosticRetentionDays },
  };
  const store = makeFakeStore(call);
  const callFinish = makeCallFinish({
    store,
    config,
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall,
    planSummarySms: () => ({ send: false, reason: null }),
    audit: () => {},
  });
  return { callFinish, store };
}

test("P2b-10 (rot vor Fix): allowSummaries=false (summarizeCall->null) OHNE diagnostic -> Transkript wird trotzdem gepurgt", async () => {
  const call = seedCall({ status: "completed", transcript: [{ role: "caller", text: "Geheim", at: AT }] });
  const { callFinish, store } = makeHarness({ call, summarizeCall: async () => null });
  await callFinish.finishCall(call);
  assert.deepEqual(store.purged, [call.id]);
});

test("#8555: allowSummaries=false + diagnostic=true -> Transkript wird trotzdem gepurgt", async () => {
  const call = seedCall({
    status: "completed",
    diagnostic: true,
    transcript: [{ role: "caller", text: "Geheim", at: AT }],
  });
  const { callFinish, store } = makeHarness({ call, summarizeCall: async () => null });
  await callFinish.finishCall(call);
  assert.deepEqual(store.purged, [call.id]);
});

test("P2b-12: diagnostic=true, aber DIAGNOSTIC_RETENTION_DAYS=0 -> Purge laeuft trotzdem (fail-closed)", async () => {
  const call = seedCall({
    status: "completed",
    diagnostic: true,
    transcript: [{ role: "caller", text: "Geheim", at: AT }],
  });
  const { callFinish, store } = makeHarness({
    call,
    summarizeCall: async () => null,
    diagnosticRetentionDays: 0,
  });
  await callFinish.finishCall(call);
  assert.deepEqual(store.purged, [call.id]);
});

test("P2b-13 (Bestandspin): erfolgreiche Summary + diagnostic=false -> Purge wie bisher", async () => {
  const call = seedCall({ status: "completed", transcript: [{ role: "caller", text: "Geheim", at: AT }] });
  const { callFinish, store } = makeHarness({
    call,
    summarizeCall: async () => ({ summary: "Zusammenfassung", actionItems: [] }),
  });
  await callFinish.finishCall(call);
  assert.deepEqual(store.purged, [call.id]);
});

test("#8555 K4.1: summarizeCall wirft -> Transkript bleibt für den nächsten Versuch", async () => {
  const call = seedCall({ status: "completed", transcript: [{ role: "caller", text: "Geheim", at: AT }] });
  const { callFinish, store } = makeHarness({
    call,
    summarizeCall: async () => {
      throw new Error("llm down");
    },
  });
  await callFinish.finishCall(call);
  assert.deepEqual(store.purged, []);
});

const wirft = async () => {
  throw new Error("llm down");
};
const keineZusammenfassung = async () => null;
const loeschenAufFehlerwegen = [
  ["Diagnose, Status failed, Frist 7", { status: "failed", diagnostic: true }, keineZusammenfassung, 7],
  ["Diagnose, Status failed, Frist 0", { status: "failed", diagnostic: true }, keineZusammenfassung, 0],
  ["kein Diagnose-Anruf, Status failed, Frist 7", { status: "failed" }, keineZusammenfassung, 7],
];
const behaltenBisZumNachholen = [
  ["Diagnose, Zusammenfassung wirft, Frist 7", { status: "completed", diagnostic: true }, 7],
  ["Diagnose, Zusammenfassung wirft, Frist 0", { status: "completed", diagnostic: true }, 0],
];
for (const [name, zustand, diagnosticRetentionDays] of behaltenBisZumNachholen) {
  test(`#8555 K4.1: scheitert die Zusammenfassung, bleibt das Transkript auch bei Diagnose für den nächsten Versuch: ${name}`, async () => {
    const call = seedCall({ ...zustand, transcript: [{ role: "caller", text: "Geheim", at: AT }] });
    const { callFinish, store } = makeHarness({ call, summarizeCall: wirft, diagnosticRetentionDays });
    await callFinish.finishCall(call);
    assert.deepEqual(store.purged, []);
  });
}
for (const [name, zustand, summarizeCall, diagnosticRetentionDays] of loeschenAufFehlerwegen) {
  test(`P2b-15: Fehlerweg löscht das Transkript immer, auch bei Diagnose (#4284, #8555): ${name} -> gelöscht`, async () => {
    const call = seedCall({ ...zustand, transcript: [{ role: "caller", text: "Geheim", at: AT }] });
    const { callFinish, store } = makeHarness({ call, summarizeCall, diagnosticRetentionDays });
    await callFinish.finishCall(call);
    assert.deepEqual(store.purged, [call.id]);
  });
}

test("P2b-20: alter beendeter Diagnose-Call -> Transkript geleert, Record bleibt", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_old",
        status: "completed",
        diagnostic: true,
        endedAt: daysAgo(10),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const purged = purgeExpiredDiagnosticTranscripts(s, 7);
  assert.equal(purged, 1);
  const call = s.calls.find((c) => c.id === "call_diag_old");
  assert.deepEqual(call.transcript, []);
  assert.ok(call, "Record existiert weiter (Abnahmekriterium 2)");
});

test("P2b-21: frischer Diagnose-Call -> Transkript unangetastet", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_fresh",
        status: "completed",
        diagnostic: true,
        endedAt: daysAgo(1),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const purged = purgeExpiredDiagnosticTranscripts(s, 7);
  assert.equal(purged, 0);
  assert.deepEqual(s.calls[0].transcript, [{ role: "caller", text: "Geheim", at: AT }]);
});

test("P2b-22: alter Nicht-Diagnose-Call -> dieser Durchgang fasst ihn nicht an", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_nondiag_old",
        status: "completed",
        endedAt: daysAgo(10),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const purged = purgeExpiredDiagnosticTranscripts(s, 7);
  assert.equal(purged, 0);
  assert.deepEqual(s.calls[0].transcript, [{ role: "caller", text: "Geheim", at: AT }]);
});

test("P2b-23: aktiver Diagnose-Call (endedAt=null) -> unangetastet", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_active",
        status: "active",
        diagnostic: true,
        endedAt: null,
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const purged = purgeExpiredDiagnosticTranscripts(s, 7);
  assert.equal(purged, 0);
  assert.deepEqual(s.calls[0].transcript, [{ role: "caller", text: "Geheim", at: AT }]);
});

test("P2b-24: days=0 -> jedes beendete Diagnose-Transkript faellt (dokumentierte Asymmetrie)", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_just_ended",
        status: "completed",
        diagnostic: true,
        endedAt: daysAgo(0.001),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const purged = purgeExpiredDiagnosticTranscripts(s, 0);
  assert.equal(purged, 1);
  assert.deepEqual(s.calls[0].transcript, []);
});

test("P2b-30: pruneOldData komponiert beide Durchgaenge (diagnosticTranscripts=1, Record bleibt)", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_old",
        status: "completed",
        diagnostic: true,
        endedAt: daysAgo(10),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const removed = pruneOldData(s, { retentionDays: 30, diagnosticRetentionDays: 7, evidenceRetentionDays: 0 });
  assert.equal(removed.diagnosticTranscripts, 1);
  assert.ok(s.calls.some((c) => c.id === "call_diag_old"), "Call-Record bleibt (nur die lange Frist entfernt ihn)");
});

test("P2b-31: retentionDays=0 schaltet die Diagnose-Frist NICHT mit ab", () => {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_diag_old",
        status: "completed",
        diagnostic: true,
        endedAt: daysAgo(10),
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
  });
  const removed = pruneOldData(s, { retentionDays: 0, diagnosticRetentionDays: 7, evidenceRetentionDays: 0 });
  assert.equal(removed.diagnosticTranscripts, 1);
});

test("P2b-32: json-Store-Durchstich - pruneOldData(30,7) persistiert den Diagnose-Purge auf Platte", async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      calls: [
        seedCall({
          id: "call_diag_old",
          status: "completed",
          diagnostic: true,
          endedAt: daysAgo(10),
          transcript: [{ role: "caller", text: "geheimer diagnose text", at: AT }],
        }),
      ],
    }),
  );
  await speicher.zustandNachladen();
  const removed = await speicher.pruneOldData(30, 7);
  assert.equal(removed.diagnosticTranscripts, 1);

  const onDisk = await leseBestand(await db.clone());
  assert.ok(!JSON.stringify(onDisk).includes("geheimer diagnose text"));
  assert.ok(onDisk.calls.some((c) => c.id === "call_diag_old"), "Call-Record bleibt auf Platte");
});

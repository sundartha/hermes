import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const BEENDET = "2026-01-01T10:00:37.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];

async function baue({ speicher = {}, metering, summarizeCall, anruf = {} } = {}) {
  const { store: pgStore } = await makePgTestStore();
  const store = { ...pgStore, ...speicher };
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false }, privacy: {} },
    metering: metering ?? { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: summarizeCall ?? (async () => null),
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, { language: "de", status: "completed", endedAt: BEENDET, transcript: GESPRAECH, ...anruf });
  return { abschluss, call };
}

function fange(t, name) {
  return t.mock.method(console, name, () => {});
}

const aufrufe = (spion) => spion.mock.calls.map((aufruf) => aufruf.arguments);

test("Freigabe der Reserve scheitert mit einem Text: das Betreiber-Log nennt den Text", async (t) => {
  const fehler = fange(t, "error");
  const speicher = {
    releaseOutboundReserve: async () => {
      throw "Sperre kaputt";
    },
  };
  const { abschluss, call } = await baue({ speicher });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[reserve] release:", "Sperre kaputt"]]);
});

test("Freigabe der Reserve scheitert mit einem Error: das Betreiber-Log nennt dessen Meldung", async (t) => {
  const fehler = fange(t, "error");
  const speicher = {
    releaseOutboundReserve: async () => {
      throw new Error("Sperre defekt");
    },
  };
  const { abschluss, call } = await baue({ speicher });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[reserve] release:", "Sperre defekt"]]);
});

test("Abrechnung scheitert mit einem Text: finishCall lehnt mit dem Text ab, ohne eigene Logzeile, und der Anruf wird trotzdem abgeschlossen", async (t) => {
  const fehler = fange(t, "error");
  const abgeschlossen = [];
  const speicher = { markInboxEntry: async (id) => abgeschlossen.push(id) };
  const metering = {
    recordVoiceMinuteMeter: () => {},
    reconcileVoiceBudget: async () => {
      throw "Abrechnung kaputt";
    },
  };
  const { abschluss, call } = await baue({ speicher, metering });
  await assert.rejects(abschluss.finishCall(call), (grund) => grund === "Abrechnung kaputt");
  assert.deepEqual(aufrufe(fehler), [], "keine Logzeile [billing] settle: mehr, der Fehler steht einmal beim Aufrufer");
  assert.deepEqual(abgeschlossen, [call.id]);
});

test("Abrechnung scheitert mit einem Error: finishCall lehnt mit genau diesem Error ab, ohne eigene Logzeile", async (t) => {
  const fehler = fange(t, "error");
  const metering = {
    recordVoiceMinuteMeter: () => {},
    reconcileVoiceBudget: async () => {
      throw new Error("Abrechnung defekt");
    },
  };
  const { abschluss, call } = await baue({ metering });
  await assert.rejects(abschluss.finishCall(call), { message: "Abrechnung defekt" });
  assert.deepEqual(aufrufe(fehler), [], "keine Logzeile [billing] settle: mehr, der Fehler steht einmal beim Aufrufer");
});

test("Zusammenfassung scheitert mit einem Text: das Betreiber-Log nennt den Text und das Transkript wird gelöscht", async (t) => {
  const fehler = fange(t, "error");
  const geloescht = [];
  const speicher = { purgeTranscript: async (id) => geloescht.push(id) };
  const summarizeCall = async () => {
    throw "Zusammenfassung kaputt";
  };
  const { abschluss, call } = await baue({ speicher, summarizeCall });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[summary]", "Zusammenfassung kaputt"]]);
  assert.deepEqual(geloescht, [call.id]);
});

test("Zusammenfassung scheitert mit einem Error: das Betreiber-Log nennt dessen Meldung", async (t) => {
  const fehler = fange(t, "error");
  const summarizeCall = async () => {
    throw new Error("Zusammenfassung defekt");
  };
  const { abschluss, call } = await baue({ summarizeCall });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[summary]", "Zusammenfassung defekt"]]);
});

test("Benachrichtigung scheitert mit einem Text: das Betreiber-Log nennt den Text ohne Einzelheiten", async (t) => {
  const fehler = fange(t, "error");
  const speicher = {
    addNotification: async () => {
      throw "Schreiben kaputt";
    },
  };
  const { abschluss, call } = await baue({ speicher, anruf: { status: "cancelled", direction: "inbound", transcript: [] } });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[notification]", "Schreiben kaputt"]]);
});

test("Benachrichtigung scheitert mit einem Error mit Code: das Log nennt Meldung und Code", async (t) => {
  const fehler = fange(t, "error");
  const speicher = {
    addNotification: async () => {
      throw Object.assign(new Error("Schreiben defekt"), { code: "40P01" });
    },
  };
  const { abschluss, call } = await baue({ speicher, anruf: { status: "cancelled", direction: "inbound", transcript: [] } });
  await abschluss.finishCall(call);
  assert.deepEqual(aufrufe(fehler), [["[notification]", "Schreiben defekt", "code=40P01"]]);
});

const UEBERGABE_FAELLE = [
  { name: "ohne Fehlergrund im Rückfall", anruf: { elFallbackAt: BEENDET }, erwartet: "grund=keiner zustand=rueckfall" },
  {
    name: "mit Fehlergrund im Rückfall",
    anruf: { elFallbackAt: BEENDET, failureReason: "failed:480" },
    erwartet: "grund=failed:480 zustand=rueckfall",
  },
  { name: "ohne Verbindung zur Konversation", anruf: {}, erwartet: "grund=keiner zustand=wartet" },
];

for (const { name, anruf, erwartet } of UEBERGABE_FAELLE) {
  test(`Gescheiterte Übergabe ${name}: das Log nennt Anruf, Grund und Zustand`, async (t) => {
    const log = fange(t, "log");
    fange(t, "error");
    const { abschluss, call } = await baue({
      anruf: { costProfile: "telnyx_outbound_el_convai", answeredAt: ANGENOMMEN, ...anruf },
    });
    await abschluss.finishCall(call);
    assert.deepEqual(aufrufe(log), [[`[el-uebergabe] gescheitert call=${call.id} ${erwartet}`]]);
  });
}

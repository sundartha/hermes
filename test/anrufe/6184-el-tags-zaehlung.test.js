import { test } from "node:test";
import assert from "node:assert/strict";
import { makeElevenLabsOutbound } from "../../src/elevenlabs/outbound.js";
import { makeDefaultState, endCallRecord, recordElDetectorCounts } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { terminateAndBillCall } from "../../src/telephony/call-termination.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { waitUntil, withFetch } from "../helpers.js";

const HTTP_OK = 200;

function bauStore(id) {
  const state = makeDefaultState();
  const call = { id, tenantId: BOOTSTRAP_TENANT_ID, status: "active", elevenlabsConversationId: `conv_${id}`, answeredAt: new Date().toISOString(), endedAt: null };
  state.calls.push(call);
  const store = {
    getCall: () => call,
    leseCall: async () => call,
    load: () => state,
    addTranscript: () => {},
    recordProviderCallResult: () => {},
    recordProviderCollectedFields: () => {},
    recordCalleeConfirmedTimezone: () => {},
    recordSipCallId: () => {},
    recordFromRegistrationSource: () => {},
    recordActualSender: () => {},
    trueUpAnsweredAt: () => {},
    recordAnsweredUnclearReason: () => {},
    recordFailureReason: () => {},
    endCallRecord: (callId, status) => endCallRecord(state, callId, status).call,
    recordCallCostEvidence: () => {},
    callCostEvidence: () => null,
    recordElDetectorCounts: (callId, zaehlung) => recordElDetectorCounts(state, callId, zaehlung),
  };
  return { call, store, state };
}

async function polle(id, transcript) {
  const { call, store, state } = bauStore(id);
  const fixture = { conversation_id: call.elevenlabsConversationId, status: "done", transcript, metadata: { call_duration_secs: 5 }, analysis: null };
  let abgerechnet = false;
  const el = makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test" } }),
    terminateAndBillCall,
    billThunk: () => () => {
      abgerechnet = true;
    },
    finishCall: () => {},
  });
  const zeilen = [];
  const original = console.error;
  console.error = (...args) => zeilen.push(args.join(" "));
  try {
    await withFetch(
      async (_url, init) => (init.method === "GET" ? { ok: true, status: HTTP_OK, json: async () => fixture } : { ok: true, status: HTTP_OK }),
      async () => {
        await el.abfrageDurchLauf(call.id);
        await waitUntil(() => abgerechnet);
      },
    );
  } finally {
    console.error = original;
  }
  return { zeilen: zeilen.filter((zeile) => zeile.startsWith("[el-tags]")), zaehlung: state.calls[0].elDetectorCounts };
}

test("ein einziger gesprochener Klammer-Ausdruck des Agenten wird gezaehlt und als [el-tags]-Zeile gemeldet", async () => {
  const { zeilen, zaehlung } = await polle("6184a", [
    { role: "agent", message: "Guten Tag. [calm] Ich rufe an." },
    { role: "user", message: "Ja bitte." },
  ]);
  assert.equal(zeilen.length, 1);
  assert.match(zeilen[0], /treffer=1\b/);
  assert.ok(zeilen[0].includes("marken=[calm]"));
  assert.equal(zaehlung.elTags, 1);
});

test("Klammern der Gegenseite und Gespraech ohne Klammern werden nicht gemeldet, der Zaehler bleibt 0", async () => {
  const { zeilen, zaehlung } = await polle("6184b", [
    { role: "agent", message: "Guten Tag, ich rufe an." },
    { role: "user", message: "[lacht] ja klar" },
  ]);
  assert.deepEqual(zeilen, []);
  assert.equal(zaehlung.elTags, 0);
});

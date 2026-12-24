import express from "express";
import * as ops from "../../src/store/state-ops.js";
import { makeLeitungsplaetze } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { kundenkontextAusZustand } from "../gemeinsam/kundenkontext-aus-zustand.js";
import { kundeAusZustand } from "../helpers.js";

function makeHarnessConfig() {
  return {
    billing: {
      voiceTariffInboundCents: 6,
    },
    safety: { skipTwilioSignatureCheck: true },
    server: { publicUrl: "https://agent.test" },
    voice: {
      elevenLabsInbound: { enabled: false },
      inboundOwnerGreetingEnabled: false,
      inboundOwnerGreetingTenantIds: [],
    },
  };
}

function makeHarnessStore(state) {
  return {
    numberRecordByE164: async (e164) => state.numbers.find((nummer) => nummer.e164 === e164 && nummer.status === "active") ?? null,
    createCall: (input) => ops.createCall(state, input),
    persistCall: async () => {},
    markAnswered: (callId) => ops.markAnswered(state, callId),
    tenantContext: (tenantId) => kundenkontextAusZustand(state, tenantId),
    tenantPrivateNumber: (tenantId) => kundeAusZustand(state, tenantId).privateNumber,
    addTranscript: (callId, role, text) => ops.addTranscript(state, callId, role, text),
    getCall: (id) => ops.getCall(state, id),
    anrufHierBewacht: (id) => ops.getCall(state, id)?.status === "active",
    recordCostProfile: (callId, profil) => ops.recordCostProfile(state, callId, profil).call,
    leitungsplaetze: makeLeitungsplaetze(),
    load: () => state,
  };
}

function noopDeps() {
  return {
    directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
    ttsStore: { takeOnce: () => null },
    lifecycle: {
      armMaxDurationTimer() {},
      reattachActiveCall: async () => ({ call: null, logUnknown: true }),
    },
    finishCall: async () => {},
    webhookEvents: () => ({ parseSpeechResult: () => "" }),
    providerFromHeaders: () => "telnyx",
    inboundSignatureVerifier: () => ({ verifyInboundSignature: () => true }),
    terminateAndBillCall: async () => {},
    billThunk: () => async () => {},
  };
}

export async function startInboundHarness({ seed = {}, configureState } = {}) {
  const state = Object.assign({ ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] }, seed);
  if (configureState) configureState(state);
  const store = makeHarnessStore(state);
  const config = makeHarnessConfig();
  const { makeVoiceRoutes } = await import("../../src/anrufe/routen/voice.ts");
  const { makeVoiceRender } = await import("../../src/telephony/voice-render.ts");

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  const router = makeVoiceRoutes({
    store,
    config,
    audit: () => {},
    voiceRender: makeVoiceRender({ config }),
    ...noopDeps(),
  });
  app.use(router);

  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        store,
        stop: () => new Promise((resolveStop) => server.close(resolveStop)),
      });
    });
  });
}

export { BOOTSTRAP_TENANT_ID };

import assert from "node:assert/strict";
import { begruessungszeile } from "../helpers.js";

export const PIN_TENANT = "tenant-pin";
export const PIN_FROM = "+15550000001";
const FAKE_RESULT_POLL_MS = 5;

const PIN_NUMBER = Object.freeze({
  e164: PIN_FROM,
  tenantId: PIN_TENANT,
  status: "active",
  provider: "telnyx",
  providerAgentPhoneNumberId: "pin-phnum",
});

const PIN_STATE = Object.freeze({
  tenants: [{ id: PIN_TENANT }],
  settings: {},
  numbers: [PIN_NUMBER],
});

export function pinCall() {
  return {
    id: "call-pin-1",
    tenantId: PIN_TENANT,
    direction: "outbound",
    status: "active",
    from: PIN_FROM,
    to: "+491737250000",
    goal: "Termin vereinbaren",
    constraints: "hoechstens 40 Euro zusagen",
    context: {
      summary: "Rueckruf wegen Reklamation",
      recipient_relationship: "Kundendienst",
      desired_outcome: "Ersatztermin",
      key_facts: ["Vertragsnummer 123", "bereits einmal verschoben"],
    },
    briefing: "Kunde hat bereits zweimal angerufen.",
    mandate: {
      decide_freely: "Ersatztermin frei waehlen",
      fallback_order: "sonst Nachricht hinterlassen",
    },
  };
}

export const PIN_BEGRUESSUNGSZEILE = "Es geht um Folgendes: Termin vereinbaren.";

export function pinCallMitZeile() {
  return { ...pinCall(), ...begruessungszeile(PIN_BEGRUESSUNGSZEILE) };
}

export function pinStore({
  profil = { allowConsult: true },
  tenantContext = () => ({ ownerName: "Pin Testowner", firstName: "Pin" }),
} = {}) {
  return {
    tenantContext: async (tenantId) => ({ profile: profil, ...(await tenantContext(tenantId)) }),
    tenantTimezone: () => "Europe/Berlin",
    load: () => PIN_STATE,
    numberRecordByE164: async (e164) => (e164 === PIN_FROM ? PIN_NUMBER : null),
    recordElevenlabsConversationId: () => {},
    recordSipCallId: () => {},
    recordElDetectorCounts: () => {},
    recordFromRegistrationSource: () => {},
    recordActualSender: () => {},
    markAnswered: () => {},
    getCall: () => null,
    leseCall: async () => null,
  };
}

export const PIN_PLATTFORM_STIMME = "pin-plattform-stimme";

export function pinConfig() {
  return {
    voice: {
      elevenLabsToolToken: "pin-tool-token",
      elevenLabsOutbound: {
        apiKey: "pin-test-key",
        agentId: "pin-agent",
        agentPhoneNumberId: "pin-phnum",
        apiBase: "https://pin-test.invalid",
        resultPollMs: FAKE_RESULT_POLL_MS,
      },
    },
    telnyx: { telnyxElevenLabs: { voiceId: PIN_PLATTFORM_STIMME } },
    safety: { fakeOriginateElevenlabs: false },
  };
}

export async function sendeAnrufstartKoerper({
  makeElevenLabsOutbound,
  consultAllowedForCall,
  store = pinStore(),
  config = pinConfig(),
  lookupAvailableFor,
  call = pinCallMitZeile(),
}) {
  const { beendeAnruf, ergebnisSchreiben, erzeugeTexte } = await import("../../src/anrufe/eingang.ts");
  const { initInhaltFor } = makeElevenLabsOutbound({
    store,
    texte: erzeugeTexte(),
    config,
    beendeAnruf,
    ergebnisSchreiben,
    terminateAndBillCall: async () => {},
    billThunk: () => async () => {},
    finishCall: async () => {},
    consultAllowedForCall,
    lookupAvailableFor,
  });
  return JSON.parse(JSON.stringify({ conversation_initiation_client_data: await initInhaltFor(call) }));
}

export async function sendeAnrufstart(args) {
  const koerper = await sendeAnrufstartKoerper(args);
  const rumpf = koerper.conversation_initiation_client_data;
  assert.ok(rumpf?.dynamic_variables, "dynamic_variables fehlt im gesendeten Rumpf");
  return rumpf.dynamic_variables;
}

export function mitRegistrierterDid(store, { tenantId, e164 }) {
  const nummer = {
    id: "num_registriert_test",
    e164,
    tenantId,
    status: "active",
    provider: "telnyx",
    providerAgentPhoneNumberId: "phnum_registriert_test",
  };
  return Object.defineProperty(Object.create(store), "load", {
    value: () => ({ ...store.load(), numbers: [nummer] }),
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

import { EventEmitter } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";

import { beendeAnruf, ergebnisSchreiben, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART, KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { legRefOfCall } from "../../src/billing/call-leg-ref.ts";
import { makeElevenLabsOutbound } from "../../src/elevenlabs/outbound.js";
import { anrufFuehrtTelnyxSip, recordElevenLabsKostenBelege } from "../../src/billing/eingang.ts";
import * as ops from "../../src/store/state-ops.js";
import { CONVERSATION_DONE_MIT_KOSTEN } from "../fixtures/elevenlabs-conversations.js";
import { pgSpeicherMitAbfrageFristen } from "../gemeinsam/pg-speicher-mit-fristen.js";
import { withFetch } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID as BOOTSTRAP, warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const POLL_MS = 5;
const ZEITGRENZE_MS = 120_000;
const TRAEGER_SID = "v3:iex-a1-traeger";
const JOIN_LOG = "[join-schluessel]";
const ANRUFER_NUMMER = "+491701111111";
const EIGENE_NUMMER = "+491700000000";
const OUTBOUND_ABSENDER = "+4915005550001";
const OUTBOUND_ZIEL = "+4915005550002";
const ENTFERNTES_PROFIL = "entferntes_profil";
const IN_MEMORY_TENANT = "t_iex_a1";
const DIAL_UUID_CALL_ID = "0b6f3c1e-7d2a-4e5b-9c8d-1a2b3c4d5e6f";
const OTB_CALL_ID = CONVERSATION_DONE_MIT_KOSTEN.metadata.phone_call.call_id;
const GESPRAECH_MIT_UUID = Object.freeze({
  ...CONVERSATION_DONE_MIT_KOSTEN,
  metadata: Object.freeze({
    ...CONVERSATION_DONE_MIT_KOSTEN.metadata,
    phone_call: Object.freeze({
      ...CONVERSATION_DONE_MIT_KOSTEN.metadata.phone_call,
      call_id: DIAL_UUID_CALL_ID,
    }),
  }),
});

const pgStore = await pgSpeicherMitAbfrageFristen();

function ergebnisweg(abschluesse) {
  return makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store: pgStore,
    config: {
      voice: {
        elevenLabsOutbound: {
          apiKey: "iex-a1-key",
          agentId: "iex-a1-agent",
          apiBase: "https://iex-a1.invalid",
          resultPollMs: POLL_MS,
        },
      },
      safety: { fakeOriginateElevenlabs: false },
    },
    beendeAnruf,
    ergebnisSchreiben,
    terminateAndBillCall: async ({ persistEnd, bill }) => {
      await persistEnd?.();
      await bill?.();
      abschluesse.emit("aenderung");
    },
    billThunk: () => async () => {},
    finishCall: async () => {
      abschluesse.emit("aenderung");
    },
  });
}

async function seedInboundEl() {
  const call = pgStore.createCall({
    direction: "inbound",
    from: ANRUFER_NUMMER,
    to: EIGENE_NUMMER,
    twilioSid: TRAEGER_SID,
    tenantId: BOOTSTRAP,
  });
  await pgStore.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI);
  await pgStore.markAnswered(call.id);
  pgStore.bindInboundElConversation(call.id, {
    conversationId: "conv_iex_a1_inbound",
    nowIso: new Date().toISOString(),
    stand: await pgStore.leseCall(call.id),
  });
  pgStore.markInboundElNachlaufStarted(call.id, new Date().toISOString());
  await pgStore.save();
  return call.id;
}

function seedOutboundEl({ costProfile, conversationId }) {
  const call = pgStore.createCall({
    direction: "outbound",
    from: OUTBOUND_ABSENDER,
    to: OUTBOUND_ZIEL,
    goal: "IEX-A1",
    tenantId: BOOTSTRAP,
  });
  if (costProfile) pgStore.recordCostProfile(call.id, costProfile);
  pgStore.recordElevenlabsConversationId(call.id, conversationId);
  return call.id;
}

function traegerZeile(callId, traeger) {
  return pgStore.callCostEvidence(callId).find((zeile) => zeile.traeger === traeger);
}

async function ergebniswegFertig(callId) {
  const elZeileDa = Boolean(traegerZeile(callId, KOSTENART.ELEVENLABS_CONVAI));
  return elZeileDa && (await pgStore.leseCall(callId)).status !== "active";
}

async function holeErgebnis(t, callId, conversation) {
  const fehlerZeilen = [];
  const abschluesse = new EventEmitter();
  const originalError = console.error;
  console.error = (...args) => fehlerZeilen.push(args.join(" "));
  try {
    const antwort = async () => ({ ok: true, status: HTTP_OK, json: async () => conversation });
    await withFetch(antwort, async () => {
      await ergebnisweg(abschluesse).abfrageDurchLauf(callId);
      await warteBis(t, { quellen: [abschluesse] }, () => ergebniswegFertig(callId));
    });
  } finally {
    console.error = originalError;
    pgStore.endCallRecord(callId, "completed");
  }
  const joinZeilen = fehlerZeilen.filter((zeile) => zeile.includes(JOIN_LOG));
  return { call: await pgStore.leseCall(callId), joinZeilen };
}

test("IEX-A1-1: Inbound-EL mit UUID-call_id -> kein Join-Log, kein sipCallId, keine telnyx_sip-Zeile, Leg-Referenz = Traeger", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await seedInboundEl();
  const { call, joinZeilen } = await holeErgebnis(t, callId, GESPRAECH_MIT_UUID);
  assert.deepEqual(joinZeilen, []);
  assert.equal(call.sipCallId, null);
  assert.equal(traegerZeile(callId, KOSTENART.TELNYX_SIP), undefined);
  assert.ok(traegerZeile(callId, KOSTENART.ELEVENLABS_CONVAI), "der EL-Beleg entsteht weiterhin");
  assert.equal(legRefOfCall(call), TRAEGER_SID);
});

test("IEX-A1-2: Outbound-EL mit otb_-Kennung -> Join und telnyx_sip erwartet wie bisher", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = seedOutboundEl({ costProfile: KOSTENPROFIL.EL_CONVAI_SIP, conversationId: "conv_iex_a1_otb" });
  const { call, joinZeilen } = await holeErgebnis(t, callId, CONVERSATION_DONE_MIT_KOSTEN);
  assert.deepEqual(joinZeilen, []);
  assert.equal(call.sipCallId, OTB_CALL_ID);
  assert.equal(traegerZeile(callId, KOSTENART.TELNYX_SIP)?.reife, REIFE.ERWARTET);
});

test("IEX-A1-3: Outbound-EL mit UUID-call_id -> Waechter meldet weiter genau einmal (Positiv-Kontrolle zu IEX-A1-1)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = seedOutboundEl({ costProfile: KOSTENPROFIL.EL_CONVAI_SIP, conversationId: "conv_iex_a1_fremd" });
  const { call, joinZeilen } = await holeErgebnis(t, callId, GESPRAECH_MIT_UUID);
  assert.equal(joinZeilen.length, 1, "dieselbe Log-Erfassung sieht die Waechter-Zeile");
  assert.equal(call.sipCallId, null);
  assert.equal(traegerZeile(callId, KOSTENART.TELNYX_SIP)?.reife, REIFE.ERWARTET);
});

test("IEX-A1-4: Anruf ohne costProfile -> Join wie bisher (Legacy-Zuordnung liest sipCallId selbst)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = seedOutboundEl({ costProfile: null, conversationId: "conv_iex_a1_alt" });
  const { call } = await holeErgebnis(t, callId, CONVERSATION_DONE_MIT_KOSTEN);
  assert.equal(call.sipCallId, OTB_CALL_ID);
});

test("IEX-A1-5: anrufFuehrtTelnyxSip je Kostenprofil", () => {
  const faelle = [
    [{ costProfile: KOSTENPROFIL.EL_CONVAI_SIP }, true],
    [{ costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI }, false],
    [{ costProfile: KOSTENPROFIL.TELNYX_BUDGET }, false],
    [{ costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET }, false],
    [{ costProfile: ENTFERNTES_PROFIL }, false],
    [{ costProfile: null }, true],
    [undefined, true],
  ];
  for (const [call, erwartet] of faelle) {
    assert.equal(anrufFuehrtTelnyxSip(call), erwartet, JSON.stringify(call));
  }
});

test("IEX-A1-6: recordElevenLabsKostenBelege mit erwarteTelnyxSip false schreibt nur die EL-Zeile", () => {
  const state = ops.makeDefaultState();
  ops.registerTenant(state, IN_MEMORY_TENANT);
  const call = ops.createCall(state, {
    direction: "inbound",
    from: ANRUFER_NUMMER,
    to: EIGENE_NUMMER,
    tenantId: IN_MEMORY_TENANT,
  });
  const store = { recordCallCostEvidence: (eingabe) => ops.recordCallCostEvidence(state, eingabe) };
  recordElevenLabsKostenBelege({
    store,
    callId: call.id,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: false,
    jetzt: () => new Date(),
  });
  const traeger = ops.callCostEvidence(state, call.id).map((zeile) => zeile.traeger);
  assert.deepEqual(traeger, [KOSTENART.ELEVENLABS_CONVAI]);
});

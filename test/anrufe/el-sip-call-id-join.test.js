import test, { before } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { beendeAnruf, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { publicCall } from "../../src/store/views.ts";
import {
  CONVERSATION_DONE_WITH_ANALYSIS,
  JOIN_SCHLUESSEL_ANRUF_2,
} from "../fixtures/elevenlabs-conversations.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { warteBis } from "../pg-helpers.js";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const OTB_JOINT = JOIN_SCHLUESSEL_ANRUF_2.telnyxDetailRecord.sip_call_id;
const SCL_JOINT_NICHT = JOIN_SCHLUESSEL_ANRUF_2.startAntwort.sip_call_id;

const GESPRAECH_ANRUF_2 = Object.freeze({
  ...CONVERSATION_DONE_WITH_ANALYSIS,
  metadata: Object.freeze({
    ...CONVERSATION_DONE_WITH_ANALYSIS.metadata,
    phone_call: JOIN_SCHLUESSEL_ANRUF_2.phoneCall,
  }),
});
const CONVERSATION_ID = CONVERSATION_DONE_WITH_ANALYSIS.conversation_id;

const POLL_MS = 5;
const ZEITGRENZE_MS = 120_000;

const { pgSpeicherMitAbfrageFristen } = await import("../gemeinsam/pg-speicher-mit-fristen.js");
const pgStore = await pgSpeicherMitAbfrageFristen();

let makePgStore, BOOTSTRAP;

before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

function testConfig() {
  return {
    voice: {
      elevenLabsOutbound: {
        apiKey: "sipcallid-test-key",
        agentId: "sipcallid-agent",
        agentPhoneNumberId: "sipcallid-phnum",
        apiBase: "https://sipcallid-test.invalid",
        resultPollMs: POLL_MS,
      },
    },
    telnyx: { telnyxElevenLabs: { voiceId: "sipcallid-test-stimme" } },
    safety: { fakeOriginateElevenlabs: false },
  };
}

function outboundFactory(store) {
  return makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: testConfig(),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: async ({ persistEnd, bill }) => {
      await persistEnd?.();
      await bill?.();
    },
    billThunk: () => async () => {},
    finishCall: async () => {},
  });
}

async function mitAttrappe({ gespraech }, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => gespraech,
  });
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const neuerAnruf = () =>
  pgStore.createCall({
    direction: "outbound",
    from: "+4915005550001",
    to: "+4915005550002",
    goal: "Join-Schluessel sichern",
    tenantId: BOOTSTRAP,
  });

function mitSchreibmeldung(store, schreibmeldung) {
  return Object.defineProperty(Object.create(store), "recordSipCallId", {
    value: async (...argumente) => {
      try {
        return await store.recordSipCallId(...argumente);
      } finally {
        schreibmeldung.emit("aenderung");
      }
    },
  });
}

const anrufStillegen = (callId) => pgStore.endCallRecord(callId, "completed");

test("persistiert wird die sip_call_id aus dem Gespraechs-Datensatz, nicht der call_sid des Anbieters", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = neuerAnruf();
  assert.equal(call.sipCallId, null, "Call-Default: null, nie undefined (json<->pg-Parity)");

  const schreibmeldung = new EventEmitter();
  const outbound = outboundFactory(mitSchreibmeldung(pgStore, schreibmeldung));
  const gefunden = await mitAttrappe(
    { gespraech: GESPRAECH_ANRUF_2 },
    async () => {
      await pgStore.recordElevenlabsConversationId(call.id, CONVERSATION_ID);
      await pgStore.markAnswered(call.id);
      await outbound.abfrageDurchLauf(call.id);
      return warteBis(t, { quellen: [schreibmeldung] }, async () => Boolean((await pgStore.leseCall(call.id))?.sipCallId));
    },
  );
  anrufStillegen(call.id);

  assert.ok(gefunden, "der Ergebnisabruf hat den Schluessel nicht geschrieben");
  assert.equal(
    (await pgStore.leseCall(call.id)).sipCallId,
    OTB_JOINT,
    "nur der 'otb_'-Wert steht auf dem Telnyx-Beleg - er kommt aus metadata.phone_call.call_id und wird gelesen, BEVOR der Loeschversuch den Anbieter-Datensatz mitnimmt",
  );
  assert.notEqual(
    (await pgStore.leseCall(call.id)).sipCallId,
    SCL_JOINT_NICHT,
    "die Anrufstart-Antwort liefert unter demselben Feldnamen ElevenLabs' call_sid - dieser Wert findet auf der Telefonie-Rechnung nichts (gemessen, Anruf 2 vom 17.08.2026)",
  );
  assert.equal(
    (await pgStore.leseCall(call.id)).elevenlabsConversationId,
    CONVERSATION_ID,
    "die Gespraechskennung muss am Anruf stehen - sonst misst der Fall darueber nichts",
  );
});

test("der Schluessel ueberlebt den Neustart", async () => {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) =>
      fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();

  const call = store.createCall({
    direction: "outbound",
    from: "+49",
    to: "+49",
    tenantId: BOOTSTRAP,
  });
  assert.equal(call.sipCallId, null, "pg-Call-Default: null, nie undefined");

  await store.recordSipCallId(call.id, OTB_JOINT);
  await store.recordSipCallId(call.id, "otb_zweiterversuch0000000000000");

  const wiedergeoeffnet = makePgStore(runner);
  await wiedergeoeffnet.init();
  assert.equal(
    (await wiedergeoeffnet.leseCall(call.id)).sipCallId,
    OTB_JOINT,
    "der zuerst geschriebene Schluessel MUSS in der Zeile stehen und beim Lesen zurueckkommen - sonst ist er nach dem Neustart weg",
  );
});

test("publicCall zeigt den Join-Schluessel und streicht weiterhin die Kosten-Felder", () => {
  const sicht = publicCall({
    id: "call_sichtbarkeit",
    sipCallId: OTB_JOINT,
    streamToken: "geheim",
    actualCostMicroCents: 4200,
    telnyxConversationId: "conv-telnyx",
  });

  assert.equal(sicht.sipCallId, OTB_JOINT);
  assert.equal(sicht.streamToken, undefined, "das Zugangsgeheimnis darf die API nie verlassen");
  assert.equal(sicht.actualCostMicroCents, undefined, "Kostenwerte bleiben gestrichen");
  assert.equal(sicht.telnyxConversationId, undefined, "Bestandsverhalten unveraendert");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";
import * as speicher from "../../src/store/eingang.js";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANTEN = ["t_5433_a", "t_5433_b"];
const ABSENDER = "+4930555000433";
const ZIEL = "+4915112345433";
const MANDANTEN_TOKEN = "token-5433";
const FEST_MS = Date.parse("2026-11-19T10:00:00.500Z");
const MARKER_VOR_MS = 600000;
const ANZAHL = 50;
const KENNUNGEN = Array.from({ length: ANZAHL }, (_wert, nr) => `conv_5433_${nr}`);

const gespraech = { conversation_initiation_client_data: { dynamic_variables: { callee: ZIEL, tenant_token: MANDANTEN_TOKEN } } };

async function legeAnrufAn(store, tenantId, kennung) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId, provider: "telnyx" });
  if (kennung) call.elevenlabsConversationId = kennung;
  await store.persistCall(call.id);
  return call;
}

async function aufbau() {
  const { store: b, runner } = await makePgTestStore();
  for (const id of MANDANTEN) await legeMandantAn(b, id);
  const call = await legeAnrufAn(b, BOOTSTRAP_TENANT_ID);
  const marker = speicher.makePostgresAnrufstartMarker(runner);
  await marker.setze({ callId: call.id, tenantId: call.tenantId, jetztIso: new Date(FEST_MS - MARKER_VOR_MS).toISOString() });
  const geholt = [];
  const auftrag = makeAnrufstartAuftrag({
    store: {
      leseCall: (id) => b.leseCall(id),
      anderesAnrufMitKonversation: (id, kennung) => b.anderesAnrufMitKonversation(id, kennung),
      anrufstartMarker: marker,
    },
    starte: async () => {},
    anbieterGespraeche: {
      liste: async () => ({ conversations: KENNUNGEN.map((id) => ({ conversation_id: id })), has_more: false }),
      hole: async (id) => {
        geholt.push(id);
        return id === KENNUNGEN[0] ? gespraech : null;
      },
    },
    haltAnrufStartFest: () => {},
    beendeStartUnklar: async () => {},
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async () => {},
    armeTimer: () => {},
    mandantenToken: () => MANDANTEN_TOKEN,
    jetztMs: () => FEST_MS,
  });
  return { b, geholt, laufe: () => auftrag({ payload: { callId: call.id } }) };
}

test("5433-b: Eine Kennung, die ein Anruf eines anderen Mandanten fuehrt, gilt als belegt, die uebrigen werden abgefragt", async () => {
  const { b, geholt, laufe } = await aufbau();
  await legeAnrufAn(b, MANDANTEN[1], KENNUNGEN[7]);
  await laufe();
  assert.deepEqual(geholt.toSorted(), KENNUNGEN.filter((id) => id !== KENNUNGEN[7]).toSorted());
});

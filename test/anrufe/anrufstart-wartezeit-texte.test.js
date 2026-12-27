import assert from "node:assert/strict";
import { test } from "node:test";

import { ANRUFSTART_AUSGANG, makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";
import { makePostgresAnrufstartMarker } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

const MS_JE_SEKUNDE = 1000;
const ANGELEGT_MS = Date.parse("2026-11-18T10:00:00.000Z");
const WARTEFRIST_MS = 120 * MS_JE_SEKUNDE;
const CALL_ID = "call_sg37";

async function wartenderAnruf() {
  const { runner } = await makePgTestStore();
  const spur = [];
  const uhr = { ms: ANGELEGT_MS + WARTEFRIST_MS };
  const call = {
    id: CALL_ID,
    tenantId: "t_sg37",
    to: "+4915112340088",
    status: "active",
    startedAt: new Date(ANGELEGT_MS).toISOString(),
  };
  const auftrag = makeAnrufstartAuftrag({
    store: { leseCall: async () => call, load: () => ({ calls: [call] }), anderesAnrufMitKonversation: async () => false, anrufstartMarker: makePostgresAnrufstartMarker(runner) },
    starte: async () => spur.push("starte"),
    anbieterGespraeche: { liste: async () => ({ conversations: [], has_more: false }), hole: async () => null },
    haltAnrufStartFest: () => spur.push("festgehalten"),
    beendeStartUnklar: async () => spur.push("unklar"),
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async (callId, grund) => spur.push(`ohne-wahl:${callId}:${grund}`),
    armeTimer: () => spur.push("timer"),
    wartefristMs: WARTEFRIST_MS,
    mandantenToken: () => "token",
    jetztMs: () => uhr.ms,
    platz: {
      belege: async () => false,
      beendeNachWartefrist: async (callId) => spur.push(`frist-ende:${callId}`),
      warte: async () => spur.push("warte"),
    },
  });
  return { spur, auftrag };
}

test("SG-37 Wartender Anruf ohne freie Leitung wird nach der Wartefrist nie gewaehlt", async () => {
  const { spur, auftrag } = await wartenderAnruf();
  assert.equal(await auftrag({ payload: { callId: CALL_ID } }), ANRUFSTART_AUSGANG.ABGELAUFEN);
  assert.deepEqual(spur, [`frist-ende:${CALL_ID}`]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";

const ZEITGRENZE_MS = 120_000;

const speicherStandBis = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) && stand;
  });

const CALL_ID = "call_boot_rearm";
const FRISTEN_TAKT_MS = 40;

const CONV_ID = CONVERSATION_DONE_WITH_ANALYSIS.conversation_id;

const ABRUF = Object.freeze({ methode: "GET", pfad: `/v1/convai/conversations/${CONV_ID}` });

const ANSWERED_SECONDS_AGO = 5;
const ANSWERED_AT = new Date(Date.now() - ANSWERED_SECONDS_AGO * MS_PER_SECOND).toISOString();

function activeElCallSeed() {
  return seedState({
    calls: [
      seedCall({
        id: CALL_ID,
        provider: "telnyx",
        status: "active",
        answeredAt: ANSWERED_AT,
        startedAt: ANSWERED_AT,
        maxDurationS: 3600,
        elevenlabsConversationId: CONV_ID,
        fristAbfrageAt: ANSWERED_AT,
      }),
    ],
  });
}

test("EL-BOOT-REARM: ein aktiver EL-Call mit conversation_id wird nach dem Boot als gefuehrtes Gespraech beendet, ohne den Text von ElevenLabs zu uebernehmen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle({ ...ABRUF, status: 200, inhalt: JSON.stringify(CONVERSATION_DONE_WITH_ANALYSIS), anzahl: "alle" });
  const srv = await starteHermesAufTestdatenbank({
    env: { ELEVENLABS_API_BASE: nachbau.url, ELEVENLABS_API_KEY: nachbau.umgebungFuerHermes.ELEVENLABS_API_KEY, FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: activeElCallSeed(),
  });
  try {
    const stand = await speicherStandBis(
      t,
      srv,
      (state) => state.calls.find((eintrag) => eintrag.id === CALL_ID)?.status !== "active",
    );
    const call = stand.calls.find((eintrag) => eintrag.id === CALL_ID);

    assert.ok(
      (await nachbau.anfragen(ABRUF)).length > 0,
      "der Anbieter wurde nach dem Boot ueberhaupt nach dem Ergebnis gefragt - ohne Re-Arm bleibt der Nachbau unberuehrt",
    );
    assert.equal(call.status, "completed", "ElevenLabs meldet das Gespraech als fertig, also endet der liegen gebliebene Anruf als gefuehrt");
    assert.equal(call.failureReason ?? null, null);
    assert.equal(call.summary, null, "die Kurzfassung von ElevenLabs steht nicht am Anruf");
  } finally {
    await srv.stop();
  }
});

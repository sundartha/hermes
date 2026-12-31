import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const VERSCHWINDET = "call_verschwindet";
const NAECHSTER = "call_naechster";

const gespraechVon = (callId) => `conv_${callId}`;
const abrufVon = (callId) => ({ methode: "GET", pfad: `/v1/convai/conversations/${gespraechVon(callId)}` });
const laufendesGespraech = (callId) => ({
  status: 200,
  inhalt: JSON.stringify({
    conversation_id: gespraechVon(callId),
    status: "in-progress",
    transcript: [{ role: "agent", message: "Guten Tag." }],
    analysis: null,
    metadata: { call_duration_secs: 3 },
  }),
});

const laufenderAnruf = (id) =>
  seedCall({
    id,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: isoVor(3),
    startedAt: isoVor(3),
    elevenlabsConversationId: gespraechVon(id),
  });

async function frageAb(srv, callId) {
  await setzeFrist(srv.sql, { callId, art: "abfrage", inZeit: "-1 seconds" });
  return srv.hintergrund.starte("fristen");
}

test(
  "Verschwindet ein Anruf, während Hermes seinen Verlauf bei ElevenLabs abruft, endet die Abfrage ohne Fehler, und der nächste Anruf bekommt seine Zeilen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const nachbau = await starteNachbau(t);
    const srv = await starteHermesAufTestdatenbank({
      env: nachbau.umgebungFuerHermes,
      seed: seedState({ calls: [laufenderAnruf(VERSCHWINDET), laufenderAnruf(NAECHSTER)] }),
    });
    try {
      await srv.hintergrund.anhalten();
      const angehalten = await nachbau.bestelle({ ...abrufVon(VERSCHWINDET), ausbleibt: true });
      for (const callId of [VERSCHWINDET, NAECHSTER]) await nachbau.bestelle({ ...abrufVon(callId), ...laufendesGespraech(callId) });

      const abfrage = assert.doesNotReject(frageAb(srv, VERSCHWINDET), "die Abfrage des verschwundenen Anrufs endet ohne Fehler");
      await nachbau.warteAufAnfragen(t, abrufVon(VERSCHWINDET));
      await srv.sql("DELETE FROM call WHERE id = $1", [VERSCHWINDET]);
      await nachbau.nimmZurueck(angehalten);
      await abfrage;
      await frageAb(srv, NAECHSTER);

      const { rows } = await srv.sql("SELECT call_id, role, text FROM transcript_segment ORDER BY id");
      assert.deepEqual(rows, [{ call_id: NAECHSTER, role: "agent", text: "Guten Tag." }]);
    } finally {
      await srv.stop();
    }
  },
);

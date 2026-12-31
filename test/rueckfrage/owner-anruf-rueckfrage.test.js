import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const WERKZEUG_GEHEIMNIS = "owner-anruf-rueckfrage-geheimnis";
const ERFOLG = 200;
const ZEITGRENZE_MS = 120_000;
const WARTET_AUF_CLAUDE = "wartet auf Claude";
const FRAGE = "Passt Donnerstag um 15 Uhr?";
const ANTWORT = "Donnerstag um 15 Uhr passt.";

const ENV = Object.freeze({
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
  CONSULT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});

const jsonPost = (url, body, headers = {}) =>
  abrufMitFrist(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const anrufMit = (id, gespraech, calleeIsOwner) =>
  seedCall({
    id,
    direction: "outbound",
    status: "active",
    elevenlabsConversationId: gespraech,
    maxDurationS: 300,
    calleeIsOwner,
  });

describe("Rueckfrage an Claude, auch wenn der Auftraggeber selbst abnimmt (#4395)", () => {
  for (const [name, calleeIsOwner] of [
    ["Anruf an die eigene Nummer", true],
    ["Anruf an einen Dritten", false],
  ]) {
    it(`${name}: die Antwort von Claude kommt als gesprochener Text im Webhook an`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const id = `call_owner_rf_${calleeIsOwner}`;
      const gespraech = `conv_owner_rf_${calleeIsOwner}`;
      const srv = await starteHermesAufTestdatenbank({ env: ENV, seed: seedState({ calls: [anrufMit(id, gespraech, calleeIsOwner)] }) });
      try {
        await uhrAnhalten(srv);
        let webhookStand = WARTET_AUF_CLAUDE;
        const webhook = jsonPost(
          `${srv.localUrl}/webhooks/elevenlabs/consult`,
          { conversation_id: gespraech, question: FRAGE },
          { "x-hermes-tool-token": WERKZEUG_GEHEIMNIS },
        ).then(async (res) => {
          webhookStand = `beantwortet mit ${res.status}`;
          return { status: res.status, koerper: await res.json() };
        });
        await srv.warteBis(t, () => webhookStand !== WARTET_AUF_CLAUDE || srv.stdout.includes(`[consult-raised] gestellt call=${id}`));
        assert.equal(webhookStand, WARTET_AUF_CLAUDE, "Hermes nimmt die Rueckfrage an und haelt den Webhook offen, bis Claude antwortet");

        const abgeholt = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/consult`);
        assert.equal(abgeholt.status, ERFOLG);
        const ereignis = await abgeholt.json();
        assert.deepEqual(ereignis.questions, [FRAGE]);

        const antwort = await jsonPost(`${srv.localUrl}/api/calls/${id}/consult/answer`, {
          event_id: ereignis.eventId,
          answers: [ANTWORT],
        });
        assert.equal(antwort.status, ERFOLG);

        const { status, koerper } = await webhook;
        assert.equal(status, ERFOLG);
        assert.equal(koerper.answer, ANTWORT);
      } finally {
        await srv.stop();
      }
    });
  }
});

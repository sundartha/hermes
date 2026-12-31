import assert from "node:assert/strict";
import { test } from "node:test";

import { klammerOhneTags } from "../../src/elevenlabs/sprechtext.ts";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSchaltbarenAnbieter } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const OHNE_TAGS = "eleven_v4_turbo";
const MIT_TAGS = "eleven_v3";
const AGENT_ID = "agent_klammer6441";
const BINDUNG = "6441".padStart(32, "0");

for (const { fall, text, modell, gesperrt } of [
  { fall: "eine offene Klammer", text: "Jonas [Beispiel", modell: OHNE_TAGS, gesperrt: true },
  { fall: "eine schließende Klammer", text: "Jonas ]Beispiel", modell: OHNE_TAGS, gesperrt: true },
  { fall: "eine Regieanweisung", text: "[calm] Guten Tag", modell: OHNE_TAGS, gesperrt: true },
  { fall: "ein Text ohne Klammer", text: "Guten Tag", modell: OHNE_TAGS, gesperrt: false },
  { fall: "eine Regieanweisung für ein Modell, das sie versteht", text: "[calm] Guten Tag", modell: MIT_TAGS, gesperrt: false },
])
  test(`Spricht das Modell keine Regieanweisungen, darf keine eckige Klammer in den Sprechtext: ${fall} ist ${gesperrt ? "gesperrt" : "erlaubt"}`, () => {
    assert.equal(klammerOhneTags(text, modell), gesperrt);
  });

test("Steht im Namen des Kunden eine schließende Klammer, hört ein Anrufer den Rückfallsatz ohne sie, und es wird keine Sprache bei ElevenLabs bestellt", GRENZE, async (t) => {
  const pfade = [];
  const anbieter = await starteSchaltbarenAnbieter((anfrage, antwort) => {
    pfade.push(anfrage.url);
    anfrage.resume();
    antwort.end();
  }, "klammer6441", ["owner"]);
  t.after(() => anbieter.close());
  const [wartend] = spawnSeedWartenderElCall({ callId: "call_klammer6441_in", bindungsToken: BINDUNG, answeredVorS: 2 }).calls;
  const srv = await starteHermesAufTestdatenbank({
    env: { ...anbieter.env, ...elInboundInitSpawnEnv(AGENT_ID), ELEVENLABS_MODEL: OHNE_TAGS, ELEVENLABS_PLAY_TTS_ENABLED: "true" },
    seed: { ...seedState({ tenants: [{ id: "owner", status: "active", ownerName: "Jonas ]Beispiel", firstName: "Jonas" }] }), calls: [{ ...wartend, language: "de" }] },
  });
  t.after(() => srv.stop());

  const start = await abrufMitFrist(`${srv.localUrl}/webhooks/elevenlabs/init`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hermes-init-token": EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({ ...initBindungsKoerper({ bindung: BINDUNG, agentId: AGENT_ID, conversationId: "conv_klammer6441" }), called_number: wartend.to }),
  });
  assert.equal(start.status, HTTP_NOT_FOUND, "der Sprachagent startet nicht mit diesem Namen");

  const rueckfall = await abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${wartend.id}&quelle=dial_ende`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: wartend.twilioSid }),
  });
  const ansage = (await rueckfall.text()).replaceAll("&apos;", "'");
  assert.equal(rueckfall.status, HTTP_OK);
  assert.ok(ansage.includes(">Hier ist der KI-Assistent von Jonas Beispiel. Es ist ein technischer Fehler aufgetreten"), ansage);
  assert.ok(!ansage.includes("]"), ansage);
  assert.deepEqual(pfade.filter((pfad) => pfad.startsWith("/v1/text-to-speech/")), []);
});

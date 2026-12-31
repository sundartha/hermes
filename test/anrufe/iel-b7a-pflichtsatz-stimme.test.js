import test from "node:test";
import assert from "node:assert/strict";
import { say, sayWithVoiceId, VOICE_PROFILE } from "../../src/begriffe/directives.ts";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { runPlayTtsProbe } from "../helpers/play-tts-stimm-probe.mjs";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";

const { createTtsStore } = await ladeSprachdienste();

const AGENT_STIMME = "v_agent";
const AGENT_STIMME_B = "v_agent_b";
const AGENT_SATZ = "Pflichtsatz-Testtext";
const TTS_TOKEN_TTL_MS = 60000;
const EINE_STIMME = "cqPdIo76zSHFDcSZpFov";
const DREI_VERSCHIEDENE_STIMMEN = 3;

test("IEL-B7a-1: gesetzte voiceId an say gewinnt gegen die Profil-Stimme", async () => {
  const { out, voiceIds } = await runPlayTtsProbe([
    sayWithVoiceId({ text: AGENT_SATZ, voiceProfile: VOICE_PROFILE.DE_FEMALE_NEURAL, voiceId: AGENT_STIMME }),
  ]);
  assert.deepEqual(voiceIds, [AGENT_STIMME]);
  assert.ok(out[0].audioUrl);
});

test('IEL-B7a-6: voiceId "" an der Direktive -> heutige Aufloesung in der Synthese', async () => {
  const directive = { ...say(AGENT_SATZ, VOICE_PROFILE.DE_FEMALE_NEURAL), voiceId: "" };
  const { voiceIds } = await runPlayTtsProbe([directive]);
  assert.deepEqual(voiceIds, [EINE_STIMME]);
});

test("IEL-B7a-8: gleicher Text, verschiedene Stimmen -> zwei Synthesen, zwei Audio-URLs", async () => {
  const ttsStore = createTtsStore({ ttlMs: TTS_TOKEN_TTL_MS });
  const { out, voiceIds } = await runPlayTtsProbe(
    [
      sayWithVoiceId({ text: AGENT_SATZ, voiceId: AGENT_STIMME }),
      sayWithVoiceId({ text: AGENT_SATZ, voiceId: AGENT_STIMME_B }),
      say(AGENT_SATZ),
    ],
    { ttsStore },
  );
  assert.deepEqual(voiceIds, [
    AGENT_STIMME,
    AGENT_STIMME_B,
    EINE_STIMME,
  ]);
  assert.equal(new Set(out.map((directive) => directive.audioUrl)).size, DREI_VERSCHIEDENE_STIMMEN);
});

test("IEL-B7a-9: Direktive mit voiceId rendert ohne Play-Audio byte-identisch zum Bestand", () => {
  const mitVoiceId = renderDirectives([
    sayWithVoiceId({ text: AGENT_SATZ, voiceProfile: VOICE_PROFILE.FR_FEMALE_NEURAL, voiceId: AGENT_STIMME }),
  ]);
  const bestand = renderDirectives([
    say(AGENT_SATZ, VOICE_PROFILE.FR_FEMALE_NEURAL),
  ]);
  assert.equal(mitVoiceId, bestand);
});

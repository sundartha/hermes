import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { makeDirectiveSynth } from "../../src/tts/directive-synth.js";
import { say, gather } from "../../src/telephony/directives.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { recordingStreamFetch } from "../helpers/fake-tts-stream.mjs";

const URL_PRAEFIX = "https://agent.test/voice/tts/";

function aufbau(model) {
  const puts = [];
  const synth = makeDirectiveSynth({
    config: withConfigNamespaces({
      publicUrl: "https://agent.test",
      elevenLabsPlayTts: {
        enabled: true,
        apiKey: "k",
        voiceId: "v",
        model,
        apiBase: "https://el.test",
        outputFormat: "mp3_44100_128",
        synthTimeoutMs: 2000,
        synthTotalTimeoutMs: 10000,
      },
    }),
    ttsStore: { put: (audio) => (puts.push(audio), `t${String(puts.length)}`) },
    store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
    onQuotaWarning: () => {},
  });
  return { synth, puts };
}

async function mitFetch(fn) {
  const rec = recordingStreamFetch();
  const original = globalThis.fetch;
  globalThis.fetch = rec.fetchImpl;
  const zeilen = [];
  const warn = mock.method(console, "warn", (zeile) => zeilen.push(String(zeile)));
  try {
    return { ...(await fn()), rec, zeilen };
  } finally {
    warn.mock.restore();
    globalThis.fetch = original;
  }
}

const call = { provider: "telnyx" };

test("K1: Klammer im Sprechtext bei Modell ohne Tags -> keine Anbieteranfrage, Azure-Text ohne Klammer, andere Direktiven behalten Audio", async () => {
  const { synth } = aufbau("eleven_v4_turbo");
  const { out, rec, zeilen } = await mitFetch(async () => ({
    out: await synth.synthesizeDirectiveAudio(call, [say("Hallo [calm] Welt"), say("Zweiter Satz")]),
  }));
  assert.equal(rec.urls.length, 1, "nur die klammerfreie Direktive geht zum Anbieter");
  assert.equal(out[0].audioUrl, undefined);
  assert.equal(out[0].text, "Hallo Welt");
  assert.equal(out[1].audioUrl, `${URL_PRAEFIX}t1`);
  assert.ok(zeilen.includes("[play-tts] klammer_im_sprechtext -> Azure-Fallback ohne Klammern"));
  assert.ok(zeilen.includes("[el-tags] quelle=hermes-tts treffer=1 modell=eleven_v4_turbo"));
});

test("K1: Klammer im Gather-Text -> promptText ohne Klammer, kein promptAudioUrl", async () => {
  const { synth } = aufbau("eleven_v4_turbo");
  const { out, rec } = await mitFetch(async () => ({
    out: await synth.synthesizeDirectiveAudio(call, [gather({ promptText: "Frage [softly]", action: "/voice/turn" })]),
  }));
  assert.equal(rec.urls.length, 0);
  assert.equal(out[0].promptText, "Frage");
  assert.equal(out[0].promptAudioUrl, undefined);
});

test("K1: Modell mit Tags laesst Klammer durch und schickt den Text unveraendert", async () => {
  const { synth } = aufbau("eleven_v3");
  const { out, rec } = await mitFetch(async () => ({
    out: await synth.synthesizeDirectiveAudio(call, [say("Hallo [calm]")]),
  }));
  assert.equal(JSON.parse(rec.calls[0][1].body).text, "Hallo [calm]");
  assert.equal(out[0].audioUrl, `${URL_PRAEFIX}t1`);
});

test("K5: unbekanntes Modell gilt als ohne Tags, klammerfreier Text laeuft weiter", async () => {
  const { synth } = aufbau("staging_modell_x");
  const sauber = await mitFetch(async () => ({ out: await synth.synthesizeDirectiveAudio(call, [say("Hallo")]) }));
  assert.equal(sauber.out[0].audioUrl, `${URL_PRAEFIX}t1`);
  assert.equal(sauber.zeilen.length, 0);
  const klammer = await mitFetch(async () => ({ out: await synth.synthesizeDirectiveAudio(call, [say("Hallo [calm]")]) }));
  assert.equal(klammer.rec.urls.length, 0);
});

test("K2/K8: Vorspann mit Klammer -> wirft vor dem Anbieter, gegen das gesendete Modell geprueft (nicht gegen cfg.model)", async () => {
  const { synth } = aufbau("eleven_v3");
  const rec = recordingStreamFetch();
  const original = globalThis.fetch;
  globalThis.fetch = rec.fetchImpl;
  try {
    await assert.rejects(() => synth.synthesizeVorspann("Hallo [calm]", "voice_1"), /klammer_im_sprechtext/);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(rec.urls.length, 0);
});

test("K2: Vorspann ohne Klammer wird synthetisiert", async () => {
  const { synth } = aufbau("eleven_v3");
  const { result } = await mitFetch(async () => ({ result: await synth.synthesizeVorspann("Hallo", "voice_1") }));
  assert.equal(result.ok, true);
});

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { say } from "../../src/telephony/directives.ts";
import { runPlayTtsProbe } from "../helpers/play-tts-stimm-probe.mjs";

test("Klammer im Sprechtext: keine Anbieteranfrage, Azure-Text ohne Klammer, Nachbar-Direktive behaelt Audio", async () => {
  const zeilen = [];
  const warn = mock.method(console, "warn", (zeile) => zeilen.push(String(zeile)));
  try {
    const { out, voiceIds } = await runPlayTtsProbe([say("Hallo [calm] Welt"), say("Zweiter Satz")]);
    assert.equal(voiceIds.length, 1);
    assert.equal(out[0].audioUrl, undefined);
    assert.equal(out[0].text, "Hallo Welt");
    assert.equal(out[1].audioUrl, "https://agent.test/voice/tts/probe-token-abc");
  } finally {
    warn.mock.restore();
  }
  assert.ok(zeilen.includes("[play-tts] klammer_im_sprechtext -> Azure-Fallback ohne Klammern"));
});

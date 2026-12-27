import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { say, hangup } from "../../src/begriffe/directives.ts";

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const PLAY_URL = "https://agent.test/voice/tts/tok123";

test("say() mit audioUrl -> <Play>url</Play> statt <Say>text</Say>", () => {
  const out = renderDirectives([say("Hallo Welt", undefined, PLAY_URL), hangup()]);
  assert.equal(out, XML + "<Response>" + `<Play>${PLAY_URL}</Play>` + "<Hangup/></Response>");
});

test("Fallback OHNE audioUrl bleibt byte-identisch zum Azure-<Say>-Bestand", () => {
  const out = renderDirectives([say("Tschuess", undefined)]);
  assert.equal(
    out,
    XML + '<Response><Say voice="Azure.de-DE-KatjaNeural" language="de-DE">Tschuess</Say></Response>',
  );
});

test("URL mit & und < wird korrekt XML-escaped", () => {
  const dirtyUrl = "https://agent.test/voice/tts/tok?a=1&b=<x>";
  const out = renderDirectives([say("Hi", undefined, dirtyUrl)]);
  assert.match(out, /<Play>https:\/\/agent\.test\/voice\/tts\/tok\?a=1&amp;b=&lt;x&gt;<\/Play>/);
});

import assert from "node:assert/strict";
import { test } from "node:test";

process.env.FAKE_ORIGINATE = "true";
const { voiceControl, providerFromHeaders } = await import("../../src/telephony/registry.js");

const SIGNATUR = "telnyx-signature-ed25519";
const ZEITSTEMPEL = "telnyx-timestamp";

test("Attrappe: Abbruch, Wiedergabe und Bruecke liefern ein Versprechen ohne Wert", async () => {
  const attrappe = voiceControl();
  for (const name of ["endCall", "endCallViaCallControl", "playbackStart", "bridge"]) {
    const ergebnis = attrappe[name]("x");
    assert.ok(ergebnis instanceof Promise, name);
    assert.equal(await ergebnis, undefined, name);
  }
});

test("Attrappe: Anwahl liefert ein Versprechen mit eigener Kennung je Aufruf", async () => {
  const attrappe = voiceControl();
  const ergebnis = attrappe.dialCallControl();
  assert.ok(ergebnis instanceof Promise);
  const erste = await ergebnis;
  const zweite = await attrappe.dialCallControl();
  assert.match(erste.callControlId, /^fake_cc_[0-9a-f-]{36}$/);
  assert.notEqual(erste.callControlId, zweite.callControlId);
  assert.deepEqual(Object.keys(erste), ["callControlId"]);
});

test("Anbieter aus Kopfzeilen", () => {
  const tabelle = [
    [{ [SIGNATUR]: "a", [ZEITSTEMPEL]: "1" }, "telnyx"],
    [{ [SIGNATUR]: "a" }, null],
    [{ [ZEITSTEMPEL]: "1" }, null],
    [{}, null],
    [undefined, null],
    [null, null],
  ];
  for (const [kopf, erwartet] of tabelle) {
    assert.equal(providerFromHeaders(kopf), erwartet, JSON.stringify(kopf));
  }
});

test("Renderer: die Registry reicht das konfigurierte Sprachprofil an den Telnyx-Renderer", async () => {
  const { config } = await import("../../src/config.ts");
  const { voiceRenderer } = await import("../../src/telephony/registry.js");
  const { gather } = await import("../../src/telephony/directives.ts");
  const direktiven = [gather({ promptText: "Hallo", action: "/voice/x" })];
  const vorher = config.voice.sttProfile;
  try {
    const standard = voiceRenderer("telnyx").renderDirectives(direktiven);
    assert.match(standard, /transcriptionEngine="Deepgram"/);
    assert.match(standard, /model="deepgram\/nova-3"/);
    config.voice.sttProfile = "gibt-es-nicht";
    assert.throws(
      () => voiceRenderer("telnyx").renderDirectives(direktiven),
      /unbekanntes sttProfile: gibt-es-nicht/,
    );
  } finally {
    config.voice.sttProfile = vorher;
  }
});

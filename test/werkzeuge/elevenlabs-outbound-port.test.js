import assert from "node:assert/strict";
import { test } from "node:test";

const ladePort = async () => (await import("../../src/elevenlabs/registry.ts")).elevenlabsOutbound();

const AUFBAU = { store: {}, config: { voice: { elevenLabsOutbound: {} } } };

test("Der Outbound-Port baut den Anrufstart mit Abbruch- und Nachlauf-Funktionen", async () => {
  const port = await ladePort();
  const { beendeAnruf, ergebnisSchreiben } = await import("../../src/anrufe/eingang.ts");
  const outbound = port.makeElevenLabsOutbound({ ...AUFBAU, beendeAnruf, ergebnisSchreiben });
  assert.equal(typeof outbound.endActiveCall, "function");
  assert.equal(typeof outbound.awaitAndPersistInboundElResult, "function");
});

for (const [fehlend, uebergeben] of [
  ["beendeAnruf", { ergebnisSchreiben: () => {} }],
  ["ergebnisSchreiben", { beendeAnruf: async () => {} }],
]) {
  test(`Der Outbound-Port bricht den Aufbau ohne ${fehlend} ab und nennt die Funktion, statt erst am Ende eines Anrufs zu scheitern`, async () => {
    const port = await ladePort();
    assert.throws(() => port.makeElevenLabsOutbound({ ...AUFBAU, ...uebergeben }), new RegExp(`\\b${fehlend}\\b`));
  });
}

test("Der Outbound-Port baut den Vorspann-Erzeuger als Funktion je Anruf", async () => {
  const port = await ladePort();
  const erzeuger = port.makeVorspannErzeuger({ config: {}, store: {}, synthese: async () => null });
  assert.equal(typeof erzeuger, "function");
});

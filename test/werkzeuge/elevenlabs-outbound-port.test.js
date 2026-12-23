import assert from "node:assert/strict";
import { test } from "node:test";

const ladePort = async () => (await import("../../src/elevenlabs/registry.ts")).elevenlabsOutbound();

test("Der Outbound-Port reicht den Anruf an finishCall weiter und bewertet einen nicht abgeschlossenen Anruf nicht", async () => {
  const port = await ladePort();
  const aufrufe = [];
  const finishCall = async (call) => {
    aufrufe.push(["finish", call.id]);
    return "fertig";
  };
  const summarizeCall = async (call) => aufrufe.push(["summary", call.id]);
  const mitUrteil = port.mitAuftragsurteil({ finishCall, summarizeCall });
  const ergebnis = await mitUrteil({ id: "c1", status: "failed" });
  assert.equal(ergebnis, "fertig");
  assert.deepEqual(aufrufe, [["finish", "c1"]]);
});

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

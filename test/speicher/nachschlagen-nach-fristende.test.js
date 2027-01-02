import assert from "node:assert/strict";
import { test } from "node:test";

import { bisZeitpunkt } from "../../src/store/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const ABBRUCH_DER_DATENBANK = "canceling statement due to statement timeout";

function nachschlagenMit500MsFrist({ scheitertNachMs }) {
  steuereTestUhr({ art: "anhalten" });
  return bisZeitpunkt(jetztMs() + 500, async () => {
    steuereTestUhr({ art: "vorstellen", ms: scheitertNachMs });
    throw new Error(ABBRUCH_DER_DATENBANK);
  });
}

for (const { wann, scheitertNachMs } of [
  { wann: "genau am Ende der Frist", scheitertNachMs: 500 },
  { wann: "kurz nach dem Ende der Frist", scheitertNachMs: 501 },
]) {
  test(`Bricht die Datenbank das Nachschlagen ${wann} ab, meldet Hermes die abgelaufene Frist und als Ursache den Fehler der Datenbank`, async () => {
    await assert.rejects(nachschlagenMit500MsFrist({ scheitertNachMs }), { frist: true, cause: new Error(ABBRUCH_DER_DATENBANK) });
  });
}

test("Scheitert das Nachschlagen vor dem Ende der Frist, meldet Hermes den Fehler der Datenbank und keine abgelaufene Frist", async () => {
  const fehler = await nachschlagenMit500MsFrist({ scheitertNachMs: 499 }).catch((geworfen) => geworfen);

  assert.deepEqual({ meldung: fehler.message, frist: fehler.frist }, { meldung: ABBRUCH_DER_DATENBANK, frist: undefined });
});

function datenbankAntwortetNach(ms) {
  steuereTestUhr({ art: "anhalten" });
  const datenbank = Promise.withResolvers();
  const ergebnis = bisZeitpunkt(jetztMs() + 500, () => datenbank.promise);
  steuereTestUhr({ art: "vorstellen", ms });
  datenbank.resolve("gefunden");
  return ergebnis;
}

test("Antwortet die Datenbank kurz vor dem Ende der Frist, bekommt Hermes ihre Antwort", async () => {
  assert.equal(await datenbankAntwortetNach(499), "gefunden");
});

for (const { wann, antwortNachMs } of [
  { wann: "genau am Ende der Frist", antwortNachMs: 500 },
  { wann: "kurz nach dem Ende der Frist", antwortNachMs: 501 },
]) {
  test(`Hermes wartet nur bis zum Ende der Frist auf die Datenbank: Antwortet sie erst ${wann}, meldet Hermes die abgelaufene Frist`, async () => {
    await assert.rejects(datenbankAntwortetNach(antwortNachMs), { frist: true });
  });
}

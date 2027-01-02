import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

function befunde(datei, karte = echteKarte()) {
  const ergebnis = bausteinPruefung(karteAus(karte), { dateien: [datei], importe: [] });
  return [...ergebnis.zuordnung, ...ergebnis.javascript];
}

for (const datei of [
  "src/betrieb/routen/neue-probe.js",
  "src/betrieb/routen/neue-probe.mjs",
  "src/betrieb/routen/neue-probe.cjs",
  "src/betrieb/routen/neue-probe.test.js",
  "src/betrieb/routen/neue-probe.test.mjs",
]) {
  test(`${datei} macht die Prüfung rot: genau ein Befund nennt die Datei, die Regel und den richtigen Ort`, () => {
    const gemeldet = befunde(datei);
    assert.equal(gemeldet.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(gemeldet)}`);
    assert.ok(gemeldet[0].includes(datei), gemeldet[0]);
    assert.match(gemeldet[0], /In src gibt es kein JavaScript/);
    assert.match(gemeldet[0], /als \.ts in den Ordner des Bausteins/);
  });
}

test("dieselbe Datei als .ts ergibt keinen Befund", () => {
  assert.deepEqual(befunde("src/betrieb/routen/neue-probe.ts"), []);
});

test("eine Liste erlaubter JavaScript-Dateien in der Karte nimmt keine Datei von der Regel aus", () => {
  const datei = "src/betrieb/routen/neue-probe.js";
  const gemeldet = befunde(datei, { ...echteKarte(), javascriptBestand: [datei] });
  assert.equal(gemeldet.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(gemeldet)}`);
  assert.match(gemeldet[0], /In src gibt es kein JavaScript/);
});

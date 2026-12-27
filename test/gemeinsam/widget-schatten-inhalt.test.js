import assert from "node:assert/strict";
import { test } from "node:test";

import { schattenInhalt, WING_DARK_LIVE } from "../../src/ui/karte-zusammensetzen.ts";

const GERUEST = "<html><head><title>Kopf</title><style>/*__AUSSEHEN__*/</style></head><body><main>Karte</main><!--__CODE__--></body></html>";
const AUSSEHEN = ":root{--rand:1px}main{color:red}:root{--ecke:2px}";
const inhaltAus = (geruest) => schattenInhalt({ geruest, aussehen: AUSSEHEN, fluegel: WING_DARK_LIVE });

test("Die Website bekommt von der Karte nur Stile und Körper, und die Variablen der Karte gelten am Behälter statt an der Seite", () => {
  assert.equal(
    inhaltAus(GERUEST),
    "<style>:host{all:initial;display:block;visibility:inherit}:host{--rand:1px}main{color:red}:host{--ecke:2px}</style><main>Karte</main>",
  );
});

for (const [fehlt, meldung] of [
  ["<style>", "Gerüst: <style> … </style> fehlt"],
  ["</style>", "Gerüst: <style> … </style> fehlt"],
  ["<body>", "Gerüst: <body> … </body> fehlt"],
  ["</body>", "Gerüst: <body> … </body> fehlt"],
]) {
  test(`Fehlt ${fehlt} im Gerüst der Karte, bricht der Bau der Website mit einer Meldung ab, statt eine kaputte Karte auszuliefern`, () => {
    assert.throws(() => inhaltAus(GERUEST.replace(fehlt, "")), { message: meldung });
  });
}

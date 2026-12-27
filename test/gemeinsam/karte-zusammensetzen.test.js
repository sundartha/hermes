import assert from "node:assert/strict";
import { test } from "node:test";

import { schattenInhalt, WING_DARK_LIVE } from "../../src/ui/karte-zusammensetzen.ts";

const GERUEST = "<html><head><title>Kopf</title><style>/*__AUSSEHEN__*/</style></head><body><p>Karte</p><!--__CODE__--></body></html>";
const karteAus = (geruest) => schattenInhalt({ geruest, aussehen: ":root{--rand:1px}", fluegel: WING_DARK_LIVE });

test("Die Website übernimmt von der Seite der Anrufkarte nur die Stile und den Inhalt der Karte, und die Stile gelten nur für die Karte", () => {
  const inhalt = karteAus(GERUEST);
  const ende = ":host{--rand:1px}</style><p>Karte</p>";
  assert.equal(inhalt.slice(-ende.length), ende, "So endet, was die Website übernimmt");
  assert.ok(!inhalt.includes("Kopf"), `Aus dem Kopf der Seite darf nichts in die Karte geraten: ${inhalt}`);
});

for (const tag of ["<style>", "</style>", "<body>", "</body>"]) {
  test(`Fehlt im Gerüst der Anrufkarte ${tag}, bricht der Bau der Website ab und nennt das Tag`, () => {
    assert.throws(
      () => karteAus(GERUEST.replace(tag, "")),
      (fehler) => {
        assert.ok(fehler.message.includes(tag), `Die Meldung nennt ${tag} nicht: ${fehler.message}`);
        return true;
      },
    );
  });
}

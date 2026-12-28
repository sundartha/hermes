import assert from "node:assert/strict";
import { test } from "node:test";

import { schattenInhalt, WING_DARK_LIVE } from "../../src/ui/karte-zusammensetzen.ts";

const GERUEST = "<html><head><title>Kopf</title><style>/*__SCHRIFT__*//*__AUSSEHEN__*/</style></head><body><p>Karte</p><!--__CODE__--></body></html>";
const AUSSEHEN = ":root{--rand:1px}p{color:red}:root{--ecke:2px}";
const karteAus = (geruest) => schattenInhalt({ geruest, aussehen: AUSSEHEN, fluegel: WING_DARK_LIVE });

test("Die Website übernimmt von der Seite der Anrufkarte nur die Stile und den Inhalt der Karte, und die Stile gelten nur für die Karte; die Schrift lädt sie selbst", () => {
  assert.equal(
    karteAus(GERUEST),
    "<style>:host{all:initial;display:block;visibility:inherit}:host{--rand:1px}p{color:red}:host{--ecke:2px}</style><p>Karte</p>",
  );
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

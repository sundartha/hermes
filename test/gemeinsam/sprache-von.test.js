import { test } from "node:test";
import assert from "node:assert/strict";

const ladeSprache = () =>
  import("../../src/i18n/sprache.ts").catch((fehler) => assert.fail(`src/i18n/sprache.ts mit spracheVon fehlt: ${fehler.message}`));

const ANGABE_UND_SPRACHE = [
  ["de-AT", "de"],
  ["de-CH", "de"],
  ["fr-CA", "fr"],
  ["en-US", "en"],
  ["pt-BR", "pt"],
  ["es", "es"],
  ["DE", "de"],
  [" de-at ", "de"],
  [undefined, "en"],
  [null, "en"],
  ["", "en"],
  ["x", "en"],
  ["de_AT!", "en"],
  ["1de", "en"],
  ["x-de", "en"],
  [42, "en"],
];

for (const [angabe, sprache] of ANGABE_UND_SPRACHE) {
  test(`spracheVon(${JSON.stringify(angabe) ?? "undefined"}) ergibt ${sprache}`, async () => {
    const { spracheVon } = await ladeSprache();
    assert.equal(typeof spracheVon, "function", "src/i18n/sprache.ts fuehrt spracheVon aus");
    assert.equal(spracheVon(angabe), sprache, `die Angabe ${JSON.stringify(angabe)} ergibt die Sprache ${sprache}`);
  });
}

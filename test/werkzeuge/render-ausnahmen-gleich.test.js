import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

import { RENDER_AUSGENOMMENE_PFADE } from "../../tools/deploy-weg/einstellungen.mjs";
import { stagingBauen } from "../../tools/deploy-weg/staging.mjs";

const diensteAus = (datei) => parse(readFileSync(new URL(`../../${datei}`, import.meta.url), "utf8")).services;
const dienst = (name, datei = "render.yaml") => diensteAus(datei).find((eintrag) => eintrag.name === name);

for (const [pfad, zaehlt] of [
  ["src/config.ts", true],
  ["apps/web/src/pages/index.astro", true],
  ["package.json", true],
  ["docs/x.html", false],
  ["apps/web/README.md", false],
  ["test/a.test.js", false],
  ["apps/web/test/b.test.js", false],
  ["scripts/x.mjs", false],
  ["tools/x.mjs", false],
  [".github/workflows/ci.yml", false],
]) {
  test(`Ein Merge, der nur ${pfad} ändert, zählt ${zaehlt ? "" : "nicht "}als Änderung, die Staging bauen muss`, () => {
    assert.deepEqual(stagingBauen({ ereignis: "push", merges: [[pfad]] }), { bauen: false, anzahl: zaehlt ? 1 : 0 });
  });
}

test("Render baut Hermes bei jeder Änderung neu, außer sie liegt ganz in der Ausnahmeliste", () => {
  const { ignoredPaths, ...weitereFilter } = dienst("Hermes").buildFilter;
  assert.deepEqual([...ignoredPaths].sort(), [...RENDER_AUSGENOMMENE_PFADE].sort());
  assert.deepEqual(weitereFilter, {}, "ein weiterer Filter wie paths würde Änderungen an src still vom Bau ausnehmen");
});

for (const [datei, name] of [["render.yaml", "hermes-web"], ["render-staging.yaml", "hermes-web-staging"]]) {
  test(`${name} baut, wenn sich die Website oder die Widgets aus src/ui ändern, aber nicht bei Tests der Website`, () => {
    const filter = dienst(name, datei).buildFilter;
    assert.deepEqual([...(filter?.paths ?? [])].sort(), ["apps/web/**", "src/ui/**"], `${datei}: Pfade, die einen Bau auslösen`);
    assert.deepEqual(filter?.ignoredPaths, ["apps/web/test/**"], `${datei}: Pfade, die keinen Bau auslösen`);
  });
}

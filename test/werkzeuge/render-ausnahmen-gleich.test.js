import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

import { RENDER_AUSGENOMMENE_PFADE } from "../../tools/deploy-weg/einstellungen.mjs";

const diensteAus = (datei) => parse(readFileSync(new URL(`../../${datei}`, import.meta.url), "utf8")).services;
const dienst = (name, datei = "render.yaml") => diensteAus(datei).find((eintrag) => eintrag.name === name);

test("Die Ausnahmeliste nennt genau die Pfade, die Start und Bau nicht lesen", () => {
  assert.deepEqual([...RENDER_AUSGENOMMENE_PFADE].sort(), [
    "**/*.md",
    ".github/**",
    "apps/web/test/**",
    "docs/**",
    "scripts/**",
    "test/**",
    "tools/**",
  ]);
});

test("Hermes ignoriert in render.yaml genau die Ausnahmeliste", () => {
  assert.deepEqual([...dienst("Hermes").buildFilter.ignoredPaths].sort(), [...RENDER_AUSGENOMMENE_PFADE].sort());
});

for (const [datei, name] of [["render.yaml", "hermes-web"], ["render-staging.yaml", "hermes-web-staging"]]) {
  test(`${name} baut, wenn sich die Website oder die Widgets aus src/ui ändern, aber nicht bei Tests der Website`, () => {
    const filter = dienst(name, datei).buildFilter;
    assert.deepEqual([...(filter?.paths ?? [])].sort(), ["apps/web/**", "src/ui/**"], `${datei}: Pfade, die einen Bau auslösen`);
    assert.deepEqual(filter?.ignoredPaths, ["apps/web/test/**"], `${datei}: Pfade, die keinen Bau auslösen`);
  });
}

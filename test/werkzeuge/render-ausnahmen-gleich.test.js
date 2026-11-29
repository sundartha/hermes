import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

import { RENDER_AUSGENOMMENE_PFADE } from "../../tools/deploy-weg/einstellungen.mjs";

const dienste = parse(readFileSync(new URL("../../render.yaml", import.meta.url), "utf8")).services;
const dienst = (name) => dienste.find((eintrag) => eintrag.name === name);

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

test("vodafone-agent ignoriert in render.yaml genau die Ausnahmeliste", () => {
  assert.deepEqual([...dienst("vodafone-agent").buildFilter.ignoredPaths].sort(), [...RENDER_AUSGENOMMENE_PFADE].sort());
});

test("hermes-web behält den Pfadfilter auf apps/web und nimmt dort die Tests aus", () => {
  const filter = dienst("hermes-web").buildFilter;
  assert.deepEqual(filter.paths, ["apps/web/**"]);
  assert.deepEqual(filter.ignoredPaths, ["apps/web/test/**"]);
  for (const pfad of filter.ignoredPaths) assert.ok(RENDER_AUSGENOMMENE_PFADE.includes(pfad), pfad);
});

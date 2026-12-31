import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";

let site;

before(() => {
  site = builtSite();
});

after(() => removeBuild(site?.workDir));

test("Gebaute Startseite: jede id steht nur einmal, damit keine Fassung auf Muster der anderen, versteckten Fassung zeigt", () => {
  const html = readFileSync(join(site.distDir, "index.html"), "utf8");
  const ids = [...html.matchAll(/\sid="([^"]+)"/gu)].map((treffer) => treffer[1]);
  const doppelt = [...new Set(ids.filter((id, nummer) => ids.indexOf(id) !== nummer))];
  assert.deepEqual(doppelt, [], `Diese ids stehen in der Startseite mehrfach: ${doppelt.join(", ")}`);
});

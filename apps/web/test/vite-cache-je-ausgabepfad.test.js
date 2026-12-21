import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import config from "../astro.config.mjs";

const ROOT = pathToFileURL("/projekt/web/");

function cacheDirFuer(ausgabe) {
  const integration = config.integrations.find((i) => i.name === "vite-cache-je-outdir");
  let ergebnis;
  integration.hooks["astro:config:setup"]({
    config: { outDir: pathToFileURL(ausgabe), root: ROOT },
    updateConfig: (neu) => {
      ergebnis = neu.vite.cacheDir;
    },
  });
  return ergebnis;
}

test("zwei Ausgabeordner mit gleichem letzten Namen bekommen verschiedene Vite-Cache-Ordner", () => {
  assert.notEqual(cacheDirFuer("/tmp/a/dist/"), cacheDirFuer("/tmp/b/dist/"));
});

test("derselbe Ausgabeordner bekommt immer denselben Vite-Cache-Ordner", () => {
  assert.equal(cacheDirFuer("/tmp/a/dist/"), cacheDirFuer("/tmp/a/dist/"));
});

test("der Vite-Cache liegt unter node_modules des Webprojekts", () => {
  const dir = cacheDirFuer("/tmp/a/dist/");
  assert.ok(dir.startsWith(fileURLToPath(new URL("./node_modules/.vite-", ROOT))));
});

test("der Cache-Ordner heisst .vite-<Ordnername>-<12 Hex-Zeichen>", () => {
  assert.match(cacheDirFuer("/tmp/a/dist/"), /\/\.vite-dist-[0-9a-f]{12}\/$/);
});

function astroCacheDirFuer(ausgabe) {
  const integration = config.integrations.find((i) => i.name === "vite-cache-je-outdir");
  let ergebnis;
  integration.hooks["astro:config:setup"]({
    config: { outDir: pathToFileURL(ausgabe), root: ROOT },
    updateConfig: (neu) => {
      ergebnis = neu.cacheDir;
    },
  });
  assert.ok(ergebnis, `der Hook setzt fuer ${ausgabe} einen eigenen Astro-Cache-Ordner (cacheDir) ueber updateConfig`);
  return String(ergebnis);
}

test("zwei Ausgabeordner mit gleichem letzten Namen bekommen verschiedene Astro-Cache-Ordner", () => {
  assert.notEqual(astroCacheDirFuer("/tmp/a/dist/"), astroCacheDirFuer("/tmp/b/dist/"));
});

test("derselbe Ausgabeordner bekommt immer denselben Astro-Cache-Ordner", () => {
  assert.equal(astroCacheDirFuer("/tmp/a/dist/"), astroCacheDirFuer("/tmp/a/dist/"));
});

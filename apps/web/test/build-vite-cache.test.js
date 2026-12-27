import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import config from "../astro.config.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const run = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULES = join(WEB_ROOT, "node_modules");
const GEMEINSAMER_ASTRO_CACHE = join(MODULES, ".astro");

function startBuild(workDir) {
  const distDir = join(workDir, "dist");
  return run("env", ["PUBLIC_GATEWAY_URL=https://gateway.example", "npx", "astro", "build", "--outDir", distDir], {
    cwd: WEB_ROOT,
  });
}

function astroCacheOf(workDir) {
  const integration = config.integrations.find((i) => i.name === "vite-cache-je-outdir");
  let cacheDir;
  integration.hooks["astro:config:setup"]({
    config: { outDir: pathToFileURL(`${join(workDir, "dist")}/`), root: pathToFileURL(`${WEB_ROOT}`) },
    updateConfig: (neu) => {
      cacheDir = neu.cacheDir;
    },
  });
  return cacheDir;
}

function cacheOf(workDir) {
  const integration = config.integrations.find((i) => i.name === "vite-cache-je-outdir");
  let cacheDir;
  integration.hooks["astro:config:setup"]({
    config: { outDir: pathToFileURL(`${join(workDir, "dist")}/`), root: pathToFileURL(`${WEB_ROOT}`) },
    updateConfig: (neu) => {
      cacheDir = neu.vite.cacheDir;
    },
  });
  return cacheDir;
}

test("Zwei gleichzeitige Builds nutzen je einen eigenen Vite- und Astro-Cache und enden beide ohne Fehler", async () => {
  mkdirSync(MODULES, { recursive: true });
  const erster = mkdtempSync(join(MODULES, ".cache-test-"));
  const zweiter = mkdtempSync(join(MODULES, ".cache-test-"));
  try {
    await Promise.all([startBuild(erster), startBuild(zweiter)]);
    assert.notEqual(cacheOf(erster), cacheOf(zweiter));
    assert.notEqual(String(astroCacheOf(erster)), String(astroCacheOf(zweiter)));
    assert.ok(existsSync(join(erster, "dist", "index.html")));
    assert.ok(existsSync(join(zweiter, "dist", "index.html")));
  } finally {
    removeBuild(erster);
    removeBuild(zweiter);
  }
  assert.equal(existsSync(cacheOf(erster)), false);
  assert.equal(existsSync(cacheOf(zweiter)), false);
});

test("Scheitert der Build, steht die Fehlerausgabe von astro in der Fehlermeldung und der Arbeitsordner ist weg", () => {
  assert.throws(
    () => buildSite(".cache-test-fehler-", "dist", { extraArgs: ["--config", "gibt-es-nicht.mjs"] }),
    /gibt-es-nicht/,
  );
  assert.deepEqual(
    readdirSync(MODULES).filter((name) => name.includes("cache-test-fehler-")),
    [],
  );
});

test("Ein Build legt keinen gemeinsamen Astro-Cache unter node_modules an, und removeBuild raeumt seinen eigenen weg", () => {
  rmSync(GEMEINSAMER_ASTRO_CACHE, { recursive: true, force: true });
  const { workDir } = buildSite(".cache-test-astro-", "dist");
  const astroCache = astroCacheOf(workDir);
  try {
    assert.equal(
      existsSync(GEMEINSAMER_ASTRO_CACHE),
      false,
      "der Build schreibt seinen Astro-Cache in einen eigenen Ordner je Ausgabeordner, nicht nach node_modules/.astro",
    );
    assert.ok(astroCache, "der Hook setzt einen eigenen Astro-Cache-Ordner (cacheDir) fuer den Build");
  } finally {
    removeBuild(workDir);
  }
  assert.equal(existsSync(astroCache), false, "removeBuild entfernt den Astro-Cache-Ordner des Builds");
});

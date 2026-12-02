import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import config from "../astro.config.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const run = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULES = join(WEB_ROOT, "node_modules");
const GATEWAY = "https://vodafone-agent.onrender.com";

function startBuild(workDir) {
  const distDir = join(workDir, "dist");
  return run("npx", ["astro", "build", "--outDir", distDir], {
    cwd: WEB_ROOT,
    env: { ...process.env, PUBLIC_GATEWAY_URL: GATEWAY },
  });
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

test("Zwei gleichzeitige Builds nutzen je einen eigenen Vite-Cache und enden beide ohne Fehler", async () => {
  mkdirSync(MODULES, { recursive: true });
  const erster = mkdtempSync(join(MODULES, ".cache-test-"));
  const zweiter = mkdtempSync(join(MODULES, ".cache-test-"));
  try {
    await Promise.all([startBuild(erster), startBuild(zweiter)]);
    assert.ok(existsSync(cacheOf(erster)));
    assert.ok(existsSync(cacheOf(zweiter)));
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
  const vorher = process.env.PUBLIC_GATEWAY_URL;
  delete process.env.PUBLIC_GATEWAY_URL;
  try {
    assert.throws(() => buildSite(".cache-test-fehler-", "dist"), /PUBLIC_GATEWAY_URL fehlt/);
    assert.deepEqual(
      readdirSync(MODULES).filter((name) => name.includes("cache-test-fehler-")),
      [],
    );
  } finally {
    process.env.PUBLIC_GATEWAY_URL = vorher;
  }
});

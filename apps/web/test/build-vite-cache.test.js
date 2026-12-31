import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { removeBuild } from "./gebaute-seite.js";

const run = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULES = join(WEB_ROOT, "node_modules");
const SHARED_ASTRO_CACHE = join(MODULES, ".astro");

const cachesOf = (output) => readdirSync(MODULES).filter((name) => name.startsWith(`.vite-${output}-`));

function startBuild(distDir) {
  return run("env", ["PUBLIC_GATEWAY_URL=https://gateway.example", "npx", "astro", "build", "--outDir", distDir], { cwd: WEB_ROOT });
}

test("Zwei gleichzeitige Builds der Website werden beide fertig, jeder mit eigenem Cache, und nach dem Aufräumen bleibt davon nichts zurück", async () => {
  mkdirSync(MODULES, { recursive: true });
  rmSync(SHARED_ASTRO_CACHE, { recursive: true, force: true });
  const firstOutput = `erste-${randomUUID()}`;
  const secondOutput = `zweite-${randomUUID()}`;
  const firstDir = mkdtempSync(join(MODULES, ".cache-test-"));
  const secondDir = mkdtempSync(join(MODULES, ".cache-test-"));
  try {
    await Promise.all([startBuild(join(firstDir, firstOutput)), startBuild(join(secondDir, secondOutput))]);
    assert.ok(existsSync(join(firstDir, firstOutput, "index.html")), "Der erste Build hat keine Startseite");
    assert.ok(existsSync(join(secondDir, secondOutput, "index.html")), "Der zweite Build hat keine Startseite");
    assert.equal(existsSync(SHARED_ASTRO_CACHE), false, "Ein Build schreibt in den gemeinsamen Cache node_modules/.astro");
    assert.equal(cachesOf(firstOutput).length, 1, "Der erste Build hat keinen eigenen Cache");
    assert.equal(cachesOf(secondOutput).length, 1, "Der zweite Build hat keinen eigenen Cache");
  } finally {
    removeBuild(firstDir);
    removeBuild(secondDir);
  }
  assert.deepEqual([...cachesOf(firstOutput), ...cachesOf(secondOutput)], [], "Nach dem Aufräumen liegen noch Caches der Builds da");
});

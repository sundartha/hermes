import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PLAN_CATALOG } from "../src/lib/plans.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const SHELL_RUNNER = fileURLToPath(new URL("./aktivierung-dom-shell.js", import.meta.url));
const WORK_PREFIX = ".aktivierung-dom-";
const BUILD_DIR = "dist-aktivierung-dom";
const run = promisify(execFile);

let distDir;
let workDir;

before(() => {
  ({ workDir, distDir } = buildSite(WORK_PREFIX, BUILD_DIR));
});

after(() => {
  removeBuild(workDir);
});

test("Aktivierung: Zahlungsstatus ohne Feld paymentEnabled zeigt die Plan-Kacheln und den Ausweg „Später“", async () => {
  const { stdout } = await run(process.execPath, [SHELL_RUNNER, distDir]);
  const seen = JSON.parse(stdout);
  assert.deepEqual(seen.errors, [], "Fehler beim Ausführen der Shell");
  assert.deepEqual(seen.external, [], "Aufruf außerhalb der Probe-Adresse");
  assert.equal(seen.pendingShown, true, "die Aktivierungs-Region ist sichtbar");
  assert.equal(seen.billingStatusAsked, true, "die Seite fragt den Zahlungsstatus ab");
  assert.equal(
    seen.tiles,
    PLAN_CATALOG.length,
    "die Web-Oberfläche zeigt den Zahlungsteil (eine Kachel je Plan), ohne ein Feld paymentEnabled zu lesen",
  );
  assert.equal(seen.skipShown, true, "neben den Plan-Kacheln steht der Ausweg „Später“");
});

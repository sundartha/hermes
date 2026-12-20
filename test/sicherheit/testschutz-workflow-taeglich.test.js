import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const WACKLER = fileURLToPath(new URL("../../.github/workflows/wackler.yml", import.meta.url));
const ALTER_WORKFLOW = fileURLToPath(new URL("../../.github/workflows/testschutz.yml", import.meta.url));
const CI = parse(readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8"));
const lies = () => `${readFileSync(WACKLER, "utf8")}\n`;
const AUSLOESER = ["schedule", "workflow_dispatch", "workflow_call"];
const TAEGLICH_UM_4_41 = "41 4 * * *";

function abschnitt(text, kopf, einrueckung) {
  const muster = new RegExp(`^${kopf}\\n((?: {${einrueckung}}.*\\n|\\n)+)`, "m");
  return muster.exec(text)?.[1];
}

function job(name) {
  const text = abschnitt(lies(), ` {2}${name}:`, 4);
  assert.ok(text, `Job ${name} fehlt in wackler.yml`);
  return text;
}

function rechte(jobText) {
  const block = abschnitt(jobText, " {4}permissions:", 6) ?? "";
  return Object.fromEntries([...block.matchAll(/^ {6}([a-z-]+): (\S+)$/gm)].map(([, recht, stufe]) => [recht, stufe]));
}

test("Den eigenen Workflow testschutz.yml gibt es nicht mehr", () => {
  assert.equal(existsSync(ALTER_WORKFLOW), false, "testschutz.yml entfällt, damit der Testschutz in der Merge-Schlange nicht doppelt läuft");
});

test("Der Workflow wackler.yml startet nur täglich um 4:41 UTC, von Hand und als Aufruf aus einem anderen Workflow", () => {
  const ausloeser = parse(lies()).on;
  assert.deepEqual(Object.keys(ausloeser).toSorted(), [...AUSLOESER].toSorted(), "wackler.yml startet nur bei schedule, workflow_dispatch und workflow_call");
  assert.deepEqual(ausloeser.schedule, [{ cron: TAEGLICH_UM_4_41 }], `wackler.yml startet täglich mit cron "${TAEGLICH_UM_4_41}"`);
});

test("Der Job wackler-schliessen darf nur Issues schreiben", () => {
  const vergeben = rechte(job("wackler-schliessen"));
  assert.deepEqual(vergeben, { contents: "read", issues: "write", actions: "read" }, "wackler-schliessen behält seine Rechte");
});

test("Der Job wackler-schliessen ruft --stabil mit GITHUB_TOKEN auf und behält keine Zugangsdaten im Checkout", () => {
  const schliessen = job("wackler-schliessen");
  assert.match(schliessen, /^\s+run: node tools\/ci-issues\.mjs --stabil$/m, "wackler-schliessen muss node tools/ci-issues.mjs --stabil aufrufen");
  assert.match(schliessen, /^\s+GITHUB_TOKEN: \$\{\{ (?:github\.token|secrets\.GITHUB_TOKEN) \}\}$/m, "wackler-schliessen braucht GITHUB_TOKEN in env");
  assert.match(schliessen, /persist-credentials: false/, "der Checkout von wackler-schliessen setzt persist-credentials: false");
});

test("ci.yml hat keinen Job testschutz mehr", () => {
  assert.equal(CI.jobs.testschutz, undefined, "ci.yml hat keinen Job testschutz, die Hülle des Bausystems setzt die Regel vor ihrem Commit durch");
});

test("ci.yml startet im PR nur bei opened, synchronize und reopened, nie bei labeled oder unlabeled", () => {
  assert.deepEqual(CI.on.pull_request.types, ["opened", "synchronize", "reopened"], "ci.yml startet im PR nur bei opened, synchronize und reopened, nicht bei geändertem Text");
  const prAktionen = CI.on.pull_request.types;
  for (const art of ["labeled", "unlabeled"]) assert.ok(!prAktionen.includes(art), `ci.yml startet nicht bei ${art}`);
});

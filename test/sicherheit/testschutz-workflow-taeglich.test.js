import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const WACKLER = fileURLToPath(new URL("../../.github/workflows/wackler.yml", import.meta.url));
const ALTER_WORKFLOW = fileURLToPath(new URL("../../.github/workflows/testschutz.yml", import.meta.url));
const CI = parse(readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8"));
const lies = () => `${readFileSync(WACKLER, "utf8")}\n`;
const ZEIT_EREIGNISSE = ["schedule", "workflow_dispatch"];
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

function laeuftTestschutz(github) {
  const bedingung = CI.jobs.testschutz.if;
  if (bedingung === undefined) return true;
  const ohneKlammer = String(bedingung).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  const javaScript = ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
  const funktionen = { always: () => true, success: () => true, contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };
  return Boolean(new Function("github", ...Object.keys(funktionen), `return ${javaScript};`)(github, ...Object.values(funktionen)));
}

const pullRequest = (aktion, aenderungen) => ({ event_name: "pull_request", event: { action: aktion, changes: aenderungen } });

test("Den eigenen Workflow testschutz.yml gibt es nicht mehr", () => {
  assert.equal(existsSync(ALTER_WORKFLOW), false, "testschutz.yml entfällt, damit der Testschutz in der Merge-Schlange nicht doppelt läuft");
});

test("Der Workflow wackler.yml startet nur täglich um 4:41 UTC und von Hand", () => {
  const ausloeser = parse(lies()).on;
  assert.deepEqual(Object.keys(ausloeser).toSorted(), [...ZEIT_EREIGNISSE].toSorted(), "wackler.yml startet nur bei schedule und workflow_dispatch");
  assert.deepEqual(ausloeser.schedule, [{ cron: TAEGLICH_UM_4_41 }], `wackler.yml startet täglich mit cron "${TAEGLICH_UM_4_41}"`);
});

test("Der Job wackler-schliessen darf nur Issues schreiben", () => {
  const vergeben = rechte(job("wackler-schliessen"));
  assert.deepEqual(vergeben, { contents: "read", issues: "write", actions: "read" }, "wackler-schliessen behält seine Rechte");
});

test("Der Job wackler-schliessen ruft --stabil mit GITHUB_TOKEN auf und behält keine Zugangsdaten im Checkout", () => {
  const schliessen = job("wackler-schliessen");
  assert.match(schliessen, /^\s+run: node tools\/testschutz\.mjs --stabil$/m, "wackler-schliessen muss node tools/testschutz.mjs --stabil aufrufen");
  assert.match(schliessen, /^\s+GITHUB_TOKEN: \$\{\{ (?:github\.token|secrets\.GITHUB_TOKEN) \}\}$/m, "wackler-schliessen braucht GITHUB_TOKEN in env");
  assert.match(schliessen, /persist-credentials: false/, "der Checkout von wackler-schliessen setzt persist-credentials: false");
});

test("Der Job Testschutz in ci.yml läuft im PR bei opened, synchronize, reopened und geändertem Text, sonst nicht", () => {
  assert.ok(CI.jobs.testschutz, "ci.yml hat einen Job testschutz");
  for (const aktion of ["opened", "synchronize", "reopened"]) assert.equal(laeuftTestschutz(pullRequest(aktion)), true, `testschutz läuft bei pull_request ${aktion}`);
  assert.equal(laeuftTestschutz(pullRequest("edited", { body: { from: "alt" } })), true, "testschutz läuft bei geändertem PR-Text, damit ein nachgetragenes Zitat neu geprüft wird");
  assert.equal(laeuftTestschutz(pullRequest("edited", { title: { from: "alt" } })), false, "testschutz läuft bei einer reinen Titeländerung nicht");
  for (const ereignis of ["merge_group", "push", "schedule"]) assert.equal(laeuftTestschutz({ event_name: ereignis, event: {} }), false, `testschutz läuft nicht bei ${ereignis}`);
  const prAktionen = CI.on.pull_request.types;
  for (const art of ["labeled", "unlabeled"]) assert.ok(!prAktionen.includes(art), `ci.yml startet nicht bei ${art}`);
});

test("Der Job Testschutz in ci.yml prüft mit vollem Checkout, Lese-Rechten und GITHUB_TOKEN", () => {
  const testschutz = CI.jobs.testschutz;
  assert.equal(testschutz?.name, "Testschutz");
  assert.deepEqual(testschutz.permissions, { contents: "read", issues: "read", "pull-requests": "read" });
  const checkout = testschutz.steps.find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.equal(checkout?.with?.["fetch-depth"], 0, "Checkout in voller Tiefe");
  const pruefung = testschutz.steps.find((schritt) => /^node tools\/testschutz\.mjs\s*$/.test(String(schritt.run ?? "")));
  assert.ok(pruefung, "Ein Schritt führt node tools/testschutz.mjs ohne Argument aus");
  assert.match(String(pruefung.env?.GITHUB_TOKEN), /^\$\{\{ (?:github\.token|secrets\.GITHUB_TOKEN) \}\}$/, "Der Testschutz bekommt GITHUB_TOKEN");
});

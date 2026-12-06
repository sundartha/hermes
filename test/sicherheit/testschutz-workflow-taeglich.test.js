import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WORKFLOW = fileURLToPath(new URL("../../.github/workflows/testschutz.yml", import.meta.url));
const lies = () => `${readFileSync(WORKFLOW, "utf8")}\n`;
const PR_EREIGNISSE = ["pull_request", "merge_group"];
const ZEIT_EREIGNISSE = ["schedule", "workflow_dispatch"];

function abschnitt(text, kopf, einrueckung) {
  const muster = new RegExp(`^${kopf}\\n((?: {${einrueckung}}.*\\n|\\n)+)`, "m");
  return muster.exec(text)?.[1];
}

function job(name) {
  const text = abschnitt(lies(), ` {2}${name}:`, 4);
  assert.ok(text, `Job ${name} fehlt in testschutz.yml`);
  return text;
}

function bedingung(jobText) {
  const zeile = /^ {4}if: (.+)$/m.exec(jobText)?.[1];
  assert.ok(zeile, "Der Job hat keine Bedingung if");
  return zeile.trim().replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");
}

function vergleich(teil, ereignis) {
  const treffer = /^\(?\s*github\.event_name\s*(==|!=)\s*'([^']+)'\s*\)?$/.exec(teil.trim());
  assert.ok(treffer, `Bedingung nicht lesbar: ${teil}`);
  return treffer[1] === "==" ? ereignis === treffer[2] : ereignis !== treffer[2];
}

function laeuftBei(jobText, ereignis) {
  return bedingung(jobText)
    .split("||")
    .some((oder) => oder.split("&&").every((und) => vergleich(und, ereignis)));
}

function rechte(jobText) {
  const block = abschnitt(jobText, " {4}permissions:", 6) ?? "";
  return Object.fromEntries([...block.matchAll(/^ {6}([a-z-]+): (\S+)$/gm)].map(([, recht, stufe]) => [recht, stufe]));
}

test("Der Workflow startet zusätzlich täglich per cron und von Hand", () => {
  const ausloeser = abschnitt(lies(), "on:", 2) ?? "";
  const namen = [...ausloeser.matchAll(/^ {2}([a-z_]+):/gm)].map(([, name]) => name);
  for (const ereignis of [...PR_EREIGNISSE, ...ZEIT_EREIGNISSE]) {
    assert.ok(namen.includes(ereignis), `Auslöser ${ereignis} fehlt unter on:`);
  }
  const zeitplan = abschnitt(ausloeser, " {2}schedule:", 4) ?? "";
  assert.match(zeitplan, /-\s*cron:\s*\S/, "schedule braucht mindestens einen cron-Eintrag");
});

test("Der Job wackler-schliessen läuft nur bei schedule und workflow_dispatch", () => {
  const schliessen = job("wackler-schliessen");
  for (const ereignis of ZEIT_EREIGNISSE) assert.equal(laeuftBei(schliessen, ereignis), true, `wackler-schliessen muss bei ${ereignis} laufen`);
  for (const ereignis of PR_EREIGNISSE) assert.equal(laeuftBei(schliessen, ereignis), false, `wackler-schliessen darf bei ${ereignis} nicht laufen`);
});

test("Der Job wackler-schliessen darf nur Issues schreiben", () => {
  const vergeben = rechte(job("wackler-schliessen"));
  assert.equal(vergeben.issues, "write", "wackler-schliessen braucht issues: write");
  const schreibend = Object.entries(vergeben).filter(([, stufe]) => stufe === "write").map(([recht]) => recht);
  assert.deepEqual(schreibend, ["issues"], "wackler-schliessen bekommt kein anderes Schreibrecht");
});

test("Der Job wackler-schliessen ruft --stabil mit GITHUB_TOKEN auf und behält keine Zugangsdaten im Checkout", () => {
  const schliessen = job("wackler-schliessen");
  assert.match(schliessen, /^\s+run: node tools\/testschutz\.mjs --stabil$/m, "wackler-schliessen muss node tools/testschutz.mjs --stabil aufrufen");
  assert.match(schliessen, /^\s+GITHUB_TOKEN: \$\{\{ (?:github\.token|secrets\.GITHUB_TOKEN) \}\}$/m, "wackler-schliessen braucht GITHUB_TOKEN in env");
  assert.match(schliessen, /persist-credentials: false/, "der Checkout von wackler-schliessen setzt persist-credentials: false");
});

test("Der Pflicht-Check Testschutz läuft nur bei pull_request und merge_group und bleibt sonst gleich", () => {
  const testschutz = job("testschutz");
  for (const ereignis of PR_EREIGNISSE) assert.equal(laeuftBei(testschutz, ereignis), true, `testschutz muss bei ${ereignis} laufen`);
  for (const ereignis of ZEIT_EREIGNISSE) assert.equal(laeuftBei(testschutz, ereignis), false, `testschutz darf bei ${ereignis} nicht laufen`);
  assert.match(testschutz, /^ {4}name: Testschutz$/m);
  assert.deepEqual(rechte(testschutz), { contents: "read", issues: "read", "pull-requests": "read" });
  assert.match(testschutz, /fetch-depth: 0/);
  assert.match(testschutz, /^\s+run: node tools\/testschutz\.mjs$/m);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const MELDUNG = ".github/workflows/staging-meldung.yml";
const STAGING = readFileSync(".github/workflows/staging.yml", "utf8");
const meldung = existsSync(MELDUNG) ? readFileSync(MELDUNG, "utf8") : "";
const bedingung = (meldung.match(/\n {4}if: ([^\n]+)\n/) ?? [])[1] ?? "false";
const filter = (meldung.match(/--jq '([^']+)'/) ?? [])[1] ?? ".";

function laeuft(ergebnis, ereignis) {
  const github = { event: { workflow_run: { conclusion: ergebnis, event: ereignis } } };
  return new Function("github", `return Boolean(${bedingung});`)(github);
}

function melden(entscheiden, staging) {
  const jobs = [
    { name: "Staging entscheiden", conclusion: entscheiden },
    { name: "Staging abwarten und prüfen", conclusion: staging },
  ];
  const lauf = spawnSync("jq", [filter], { input: JSON.stringify({ jobs }), encoding: "utf8" });
  return lauf.stdout.trim();
}

test("die neue Datei lauscht auf den abgeschlossenen Lauf des Workflows staging", () => {
  assert.match(meldung, /\non:\n {2}workflow_run:\n {4}workflows: \[staging\]\n {4}types: \[completed\]\n/);
  assert.match(STAGING, /^name: staging\n/);
});

const BEDINGUNG = [
  { ergebnis: "failure", ereignis: "push", erwartet: true },
  { ergebnis: "failure", ereignis: "schedule", erwartet: true },
  { ergebnis: "failure", ereignis: "workflow_dispatch", erwartet: false },
  { ergebnis: "success", ereignis: "push", erwartet: false },
  { ergebnis: "cancelled", ereignis: "schedule", erwartet: false },
];

for (const { ergebnis, ereignis, erwartet } of BEDINGUNG) {
  test(`Meldejob bei Lauf ${ergebnis} durch ${ereignis} läuft: ${erwartet}`, () => {
    assert.equal(laeuft(ergebnis, ereignis), erwartet);
  });
}

const JOBS = [
  { entscheiden: "failure", staging: "skipped", erwartet: "true" },
  { entscheiden: "failure", staging: "success", erwartet: "false" },
  { entscheiden: "success", staging: "failure", erwartet: "false" },
  { entscheiden: "success", staging: "skipped", erwartet: "false" },
  { entscheiden: "success", staging: "success", erwartet: "false" },
];

for (const { entscheiden, staging, erwartet } of JOBS) {
  test(`entscheiden ${entscheiden} und staging ${staging} wird gemeldet: ${erwartet}`, () => {
    assert.equal(melden(entscheiden, staging), erwartet);
  });
}

test("die Meldeschritte hängen an der Prüfung und gelten je Ereignis", () => {
  assert.match(meldung, /- name: Roten Nachtlauf melden\n {8}if: steps\.pruefen\.outputs\.melden == 'true' && github\.event\.workflow_run\.event == 'schedule'\n/);
  assert.match(meldung, /- name: Roten Staging-Deploy melden\n {8}if: steps\.pruefen\.outputs\.melden == 'true' && github\.event\.workflow_run\.event == 'push'\n/);
  assert.match(meldung, /--anlass nachtlauf --commit "\$KOMMIT" --teile ""/);
  assert.match(meldung, /--anlass staginglauf --commit "\$KOMMIT" --teile ""/);
  assert.match(meldung, /KOMMIT: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
});

test("der Meldejob hat nur die nötigen Rechte und gibt keine Geheimnisse gesammelt weiter", () => {
  assert.match(meldung, /\npermissions: \{\}\n/);
  assert.match(meldung, /\n {6}contents: read\n {6}issues: write\n {6}actions: read\n/);
  assert.match(meldung, /BETTER_STACK_ALERT_URL: \$\{\{ secrets\.BETTER_STACK_ALERT_URL \}\}/);
  assert.match(meldung, /SLACK_ALERT_URL: \$\{\{ secrets\.SLACK_ALERT_URL \}\}/);
  assert.doesNotMatch(meldung, /toJSON\(secrets\)/);
});

test("staging.yml enthält die Meldeschritte nicht", () => {
  assert.doesNotMatch(STAGING, /Roten Entscheidungsjob melden/);
  assert.doesNotMatch(STAGING, /workflow_run/);
});

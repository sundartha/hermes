import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const text = readFileSync(".github/workflows/staging.yml", "utf8");
const jobs = text.slice(text.indexOf("\njobs:\n"));
const entscheidenJob = jobs.slice(jobs.indexOf("  entscheiden:\n"), jobs.indexOf("  staging:\n"));
const stagingJob = jobs.slice(jobs.indexOf("  staging:\n"), jobs.indexOf("  lastlauf:\n"));

function schritt(job, name) {
  const start = job.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, name);
  const ende = job.indexOf("\n      - name:", start + 1);
  return job.slice(start, ende < 0 ? undefined : ende);
}

for (const [name, ereignis, anlass] of [
  ["Roten Staging-Deploy melden", "push", "staginglauf"],
  ["Roten Nachtlauf melden", "schedule", "nachtlauf"],
]) {
  test(`ein roter Entscheidungsjob meldet beim Ereignis ${ereignis} mit Anlass ${anlass}`, () => {
    const s = schritt(entscheidenJob, name);
    assert.match(s, new RegExp(`if: failure\\(\\) && github\\.event_name == '${ereignis}'\\n`));
    assert.match(s, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
    assert.match(s, /BETTER_STACK_ALERT_URL: \$\{\{ secrets\.BETTER_STACK_ALERT_URL \}\}/);
    assert.match(s, /SLACK_ALERT_URL: \$\{\{ secrets\.SLACK_ALERT_URL \}\}/);
    assert.match(
      s,
      new RegExp(`run: node tools/deploy-weg\\.mjs hoertest --anlass ${anlass} --commit "\\$GITHUB_SHA" --teile ""`),
    );
  });

  test(`die Meldung im Job staging für ${anlass} bleibt, damit ein roter staging genau einmal gemeldet wird`, () => {
    const s = schritt(stagingJob, name);
    assert.match(s, new RegExp(`if: failure\\(\\) && github\\.event_name == '${ereignis}'\\n`));
    assert.match(s, new RegExp(`--anlass ${anlass} `));
  });
}

test("der Entscheidungsjob darf Issues anlegen, der Meldeschritt steht nach dem Entscheiden", () => {
  assert.match(entscheidenJob, /permissions:\n {6}contents: read\n {6}actions: read\n {6}issues: write\n/);
  assert.ok(entscheidenJob.indexOf("id: urteil") < entscheidenJob.indexOf("Roten Staging-Deploy melden"));
  assert.ok(entscheidenJob.indexOf("id: urteil") < entscheidenJob.indexOf("Roten Nachtlauf melden"));
});

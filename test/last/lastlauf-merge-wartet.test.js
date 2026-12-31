import assert from "node:assert/strict";
import { test } from "node:test";

import { ladeLasttest, VON_HAND } from "../helpers/lasttest-reihe.js";
import { EREIGNISSE, brichtAb, gruppe, workflow } from "../helpers/workflow-ausdruck.js";

const STAGING = workflow("staging.yml");
const LASTTEST = ladeLasttest();
const REIHE = VON_HAND("voll");
const HANDSTART = { github: { event_name: "workflow_dispatch" }, inputs: { alarmprobe: false, absichtlich_rot: false } };
const PUSH = { github: EREIGNISSE.push, inputs: {} };
const NACHTLAUF = { github: EREIGNISSE.schedule, inputs: {} };

function stagingGruppe(name, kontext) {
  const { concurrency } = STAGING.jobs[name];
  assert.ok(concurrency, `der Job ${name} belegt Staging nicht: ohne Concurrency-Gruppe am Job laufen Deploy und Lastlauf gleichzeitig`);
  return gruppe(concurrency, kontext);
}

test("Ein Merge deployt Staging erst nach dem laufenden Lastlauf und bricht ihn nicht ab, umgekehrt ebenso", () => {
  assert.equal(stagingGruppe("staging", PUSH), gruppe(LASTTEST.concurrency, REIHE), "Deploy und Lastlauf müssen dieselbe Gruppe belegen, sonst rollt ein Merge Staging mitten in der Messung neu aus");
  assert.equal(brichtAb(STAGING.jobs.staging.concurrency, PUSH), false, "der Deploy darf den laufenden Lastlauf nicht abbrechen");
  assert.equal(brichtAb(LASTTEST.concurrency, REIHE), false, "der Lastlauf darf den laufenden Deploy nicht abbrechen");
});

for (const was of ["nacht", "kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen", "grenzen", "skalieren"]) {
  test(`Auch ein Lastlauf ${was} belegt Staging, solange er läuft`, () => {
    assert.equal(gruppe(LASTTEST.concurrency, VON_HAND(was)), stagingGruppe("staging", PUSH), "ohne dieselbe Gruppe rollt ein Merge Staging mitten in der Messung neu aus");
  });
}

for (const was of ["vergleich", "ansturm"]) {
  test(`Ein Lasttest ${was} läuft ohne Staging, darum wartet kein Deploy auf ihn`, () => {
    assert.notEqual(gruppe(LASTTEST.concurrency, VON_HAND(was)), stagingGruppe("staging", PUSH));
  });
}

for (const [name, kontext] of [["Nachtlauf", NACHTLAUF], ["Handstart", HANDSTART]]) {
  test(`Auch der Deploy im ${name} wartet, bis Staging frei ist, und bricht nichts ab`, () => {
    assert.equal(stagingGruppe("staging", kontext), gruppe(LASTTEST.concurrency, REIHE), `der Deploy im ${name} muss dieselbe Gruppe belegen wie der Lastlauf`);
    assert.equal(brichtAb(STAGING.jobs.staging.concurrency, kontext), false);
  });
}

test("Warten mehrere Deploys und Lastläufe auf Staging, wird keiner davon abgebrochen", () => {
  const belegt = gruppe(LASTTEST.concurrency, REIHE);
  const mitglieder = Object.entries(STAGING.jobs).filter(([, job]) => job.concurrency && gruppe(job.concurrency, PUSH) === belegt);
  assert.deepEqual(mitglieder.map(([name]) => name).sort(), ["staging"], "im Ablauf „staging“ belegt genau der Deploy Staging");
  for (const [name, job] of mitglieder) assert.equal(job.concurrency.queue, "max", `ohne queue: max am Job ${name} bricht GitHub den wartenden Eintrag ab, sobald ein weiterer dazukommt`);
  assert.equal(LASTTEST.concurrency.queue, "max", "ohne queue: max am Ablauf „Lasttest“ bricht GitHub den wartenden Eintrag ab, sobald ein weiterer dazukommt");
});

test("Warten mehrere Merges, läuft danach nur der neueste, und der laufende wird nicht abgebrochen", () => {
  const naechsterMerge = { ...PUSH, github: { ...EREIGNISSE.push, sha: "naechster-kopf", event: { ...EREIGNISSE.push.event, after: "naechster-kopf" } } };
  assert.equal(gruppe(STAGING.concurrency, naechsterMerge), gruppe(STAGING.concurrency, PUSH), "ohne gemeinsame Gruppe deployen alle wartenden Merges nacheinander");
  assert.notEqual(STAGING.concurrency.queue, "max", "mit queue: max am Workflow stauen sich die Merges und deployen einzeln nacheinander");
  assert.equal(brichtAb(STAGING.concurrency, PUSH), false, "ein neuer Merge darf den laufenden Deploy nicht abbrechen");
});

test("Ein Merge ohne nötigen Deploy belegt Staging nicht, und kein Lauf wartet auf sich selbst", () => {
  assert.equal(STAGING.jobs.entscheiden.concurrency, undefined, "die Entscheidung, ob gebaut wird, braucht Staging nicht");
  const kontexte = [PUSH, NACHTLAUF, HANDSTART];
  const workflowGruppen = kontexte.map((kontext) => gruppe(STAGING.concurrency, kontext));
  for (const [name, job] of Object.entries(STAGING.jobs)) {
    if (!job.concurrency) continue;
    for (const kontext of kontexte) assert.ok(!workflowGruppen.includes(gruppe(job.concurrency, kontext)), `der Job ${name} teilt die Gruppe ${gruppe(job.concurrency, kontext)} mit einem ganzen Workflow-Lauf, der sie auch ohne Deploy belegt`);
  }
});

test("Merge, Nachtlauf und Handstart verdrängen sich nicht gegenseitig aus der Warteschlange und brechen nichts ab", () => {
  const gruppen = [PUSH, NACHTLAUF, HANDSTART].map((kontext) => gruppe(STAGING.concurrency, kontext));
  assert.equal(new Set(gruppen).size, 3, `jeder Anlass braucht seine eigene Gruppe, belegt sind ${gruppen.join(", ")}`);
  for (const kontext of [NACHTLAUF, HANDSTART]) assert.equal(brichtAb(STAGING.concurrency, kontext), false, kontext.github.event_name);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { EREIGNISSE, auswerten, textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";

const STAGING = workflow("staging.yml");
const LASTLAUF = STAGING.jobs.lastlauf;
const EINGAENGE_HANDSTART = STAGING.on.workflow_dispatch.inputs;
const ARTEN = ["kurz", "last", "spitze", "dauer", "stress"];
const HANDSTART_OHNE_LASTLAUF = { github: { event_name: "workflow_dispatch" }, inputs: { lastlauf: false, art: "kurz", alarmprobe: false, absichtlich_rot: false } };
const HANDSTART_MIT_LASTLAUF = { github: { event_name: "workflow_dispatch" }, inputs: { lastlauf: true, art: "last", alarmprobe: false, absichtlich_rot: false } };
const PUSH = { github: EREIGNISSE.push, inputs: {} };
const NACHTLAUF = { github: EREIGNISSE.schedule, inputs: {} };

function gruppe(concurrency, kontext) {
  return textMitAusdruecken(concurrency.group, kontext);
}

function brichtAb(concurrency, kontext) {
  const wert = concurrency["cancel-in-progress"];
  if (wert === undefined) return false;
  if (typeof wert === "string" && /^\s*\$\{\{[\s\S]*\}\}\s*$/.test(wert)) return Boolean(auswerten(wert, kontext));
  return wert === true || wert === "true";
}

function stagingGruppe(name, kontext) {
  const { concurrency } = STAGING.jobs[name];
  assert.ok(concurrency, `der Job ${name} belegt Staging nicht: ohne Concurrency-Gruppe am Job laufen Deploy und Lastlauf gleichzeitig`);
  return gruppe(concurrency, kontext);
}

test("Ein Merge deployt Staging erst nach dem laufenden Lastlauf und bricht ihn nicht ab, umgekehrt ebenso", () => {
  assert.equal(stagingGruppe("staging", PUSH), stagingGruppe("lastlauf", HANDSTART_MIT_LASTLAUF), "Deploy und Lastlauf müssen dieselbe Gruppe belegen, sonst rollt ein Merge Staging mitten in der Messung neu aus");
  assert.equal(brichtAb(STAGING.jobs.staging.concurrency, PUSH), false, "der Deploy darf den laufenden Lastlauf nicht abbrechen");
  assert.equal(brichtAb(LASTLAUF.concurrency, HANDSTART_MIT_LASTLAUF), false, "der Lastlauf darf den laufenden Deploy nicht abbrechen");
});

for (const [name, kontext] of [["Nachtlauf", NACHTLAUF], ["Handstart", HANDSTART_OHNE_LASTLAUF]]) {
  test(`Auch der Deploy im ${name} wartet, bis Staging frei ist, und bricht nichts ab`, () => {
    assert.equal(stagingGruppe("staging", kontext), stagingGruppe("lastlauf", HANDSTART_MIT_LASTLAUF), `der Deploy im ${name} muss dieselbe Gruppe belegen wie der Lastlauf`);
    assert.equal(brichtAb(STAGING.jobs.staging.concurrency, kontext), false);
  });
}

test("Warten mehrere Deploys und Lastläufe auf Staging, wird keiner davon abgebrochen", () => {
  const belegt = stagingGruppe("lastlauf", HANDSTART_MIT_LASTLAUF);
  const mitglieder = Object.entries(STAGING.jobs).filter(([, job]) => job.concurrency && gruppe(job.concurrency, PUSH) === belegt);
  assert.deepEqual(mitglieder.map(([name]) => name).sort(), ["lastlauf", "staging"], "genau Deploy und Lastlauf belegen Staging");
  for (const [name, job] of mitglieder) assert.equal(job.concurrency.queue, "max", `ohne queue: max am Job ${name} bricht GitHub den wartenden Eintrag ab, sobald ein weiterer dazukommt`);
});

test("Warten mehrere Merges, läuft danach nur der neueste, und der laufende wird nicht abgebrochen", () => {
  assert.equal(gruppe(STAGING.concurrency, PUSH), "staging-push");
  assert.notEqual(STAGING.concurrency.queue, "max", "mit queue: max am Workflow stauen sich die Merges und deployen einzeln nacheinander");
  assert.equal(brichtAb(STAGING.concurrency, PUSH), false, "ein neuer Merge darf den laufenden Deploy nicht abbrechen");
});

test("Ein Merge ohne nötigen Deploy belegt Staging nicht, und kein Lauf wartet auf sich selbst", () => {
  assert.equal(STAGING.jobs.entscheiden.concurrency, undefined, "die Entscheidung, ob gebaut wird, braucht Staging nicht");
  const kontexte = [PUSH, NACHTLAUF, HANDSTART_OHNE_LASTLAUF, HANDSTART_MIT_LASTLAUF];
  const workflowGruppen = kontexte.map((kontext) => gruppe(STAGING.concurrency, kontext));
  for (const [name, job] of Object.entries(STAGING.jobs)) {
    if (!job.concurrency) continue;
    for (const kontext of kontexte) assert.ok(!workflowGruppen.includes(gruppe(job.concurrency, kontext)), `der Job ${name} teilt die Gruppe ${gruppe(job.concurrency, kontext)} mit einem ganzen Workflow-Lauf, der sie auch ohne Deploy belegt`);
  }
});

test("Nachtlauf und Handstart ohne Lastlauf behalten ihre eigene Gruppe und brechen nichts ab", () => {
  assert.equal(gruppe(STAGING.concurrency, NACHTLAUF), "staging-schedule");
  assert.equal(brichtAb(STAGING.concurrency, NACHTLAUF), false);
  assert.equal(gruppe(STAGING.concurrency, HANDSTART_OHNE_LASTLAUF), "staging-workflow_dispatch");
  assert.equal(brichtAb(STAGING.concurrency, HANDSTART_OHNE_LASTLAUF), false);
});

test("Die Beschreibung der Lastart verweist auf scripts/last/arten.mjs und schreibt keine Raten oder Dauern ab", () => {
  const beschreibung = EINGAENGE_HANDSTART.art.description;
  assert.ok(beschreibung.includes("scripts/last/arten.mjs"), "die Beschreibung von art verweist auf scripts/last/arten.mjs");
  for (const art of ARTEN) assert.ok(beschreibung.includes(art), `die Beschreibung nennt die Art ${art}`);
  assert.doesNotMatch(beschreibung, /\d/, "die Beschreibung von art enthält keine abgeschriebenen Zahlen");
});

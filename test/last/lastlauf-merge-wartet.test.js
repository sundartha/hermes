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

test("Ein Merge auf master landet in der Gruppe des laufenden Lastlaufs und bricht ihn nicht ab, er wartet", () => {
  assert.equal(gruppe(STAGING.concurrency, PUSH), "staging-push");
  assert.equal(gruppe(LASTLAUF.concurrency, HANDSTART_MIT_LASTLAUF), gruppe(STAGING.concurrency, PUSH), "der Push-Lauf teilt die Gruppe mit dem Lastlauf-Job und wartet dahinter");
  assert.equal(brichtAb(STAGING.concurrency, PUSH), false, "ein Push-Lauf darf den laufenden Lastlauf nicht abbrechen, er wartet");
  assert.equal(brichtAb(LASTLAUF.concurrency, HANDSTART_MIT_LASTLAUF), false);
});

test("Mehrere Merges während eines laufenden Laufs: kein Lauf bricht ab, nur der Lastlauf hat eine eigene Gruppe", () => {
  assert.equal(brichtAb(STAGING.concurrency, PUSH), false, "für push darf kein cancel-in-progress true ergeben, der neueste wartende Lauf ersetzt die älteren");
  for (const [name, job] of Object.entries(STAGING.jobs)) {
    if (job.concurrency === undefined) continue;
    assert.equal(name, "lastlauf", `nur der Lastlauf hat eine eigene Concurrency-Gruppe, nicht ${name}`);
    assert.equal(brichtAb(job.concurrency, PUSH), false);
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

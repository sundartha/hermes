import assert from "node:assert/strict";
import { test } from "node:test";

import { STUFEN, teileVon } from "../../scripts/last/bestand-stufen.mjs";
import { EREIGNISSE, brichtAb, gruppe, workflow } from "../helpers/workflow-ausdruck.js";

const BESTAND = workflow("bestand.yml");
const STAGING = workflow("staging.yml");
const DEPLOY = STAGING.jobs.staging;
const PUSH = { github: EREIGNISSE.push, inputs: {} };

function kontextDesTeils(stufe, teil) {
  return { github: { event_name: "workflow_dispatch" }, inputs: { bestand: stufe }, matrix: { teil } };
}

function belegungDesTeils() {
  const { concurrency } = BESTAND.jobs.anlegen;
  assert.ok(concurrency, "der Job anlegen belegt Staging nicht: ohne Concurrency-Gruppe am Job rollt ein Merge Staging mitten im Teil neu aus");
  return concurrency;
}

for (const stufe of Object.keys(STUFEN)) {
  test(`Ein Merge deployt Staging erst nach dem laufenden Teil des Bestands ${stufe} und bricht ihn nicht ab, umgekehrt ebenso`, () => {
    const belegung = belegungDesTeils();
    for (const { teil } of teileVon(stufe)) {
      const kontext = kontextDesTeils(stufe, teil);
      assert.equal(gruppe(belegung, kontext), gruppe(DEPLOY.concurrency, PUSH), `Teil ${teil} und der Deploy müssen dieselbe Gruppe belegen`);
      assert.equal(brichtAb(belegung, kontext), false, `Teil ${teil} darf den laufenden Deploy nicht abbrechen`);
    }
    assert.equal(brichtAb(DEPLOY.concurrency, PUSH), false, "der Deploy darf den laufenden Teil nicht abbrechen");
  });
}

test("Zwischen zwei Teilen des Bestands ist Staging frei: nur der einzelne Teil belegt es, nicht der ganze Lauf", () => {
  const belegt = gruppe(belegungDesTeils(), kontextDesTeils("S2", 0));
  assert.notEqual(gruppe(BESTAND.concurrency, kontextDesTeils("S2", 0)), belegt, "belegt der ganze Lauf Staging, wartet ein Merge bis zum Ende aller Teile, und die Teile warten auf den eigenen Lauf");
  for (const name of ["vorbereiten", "abschliessen"]) assert.equal(BESTAND.jobs[name].concurrency, undefined, `der Job ${name} legt nichts an und darf keinen Deploy aufhalten`);
});

test("Ein Teil des Bestands, der auf Staging wartet, geht durch weitere Merges nicht verloren", () => {
  assert.equal(belegungDesTeils().queue, "max", "ohne queue: max am Job anlegen bricht GitHub den wartenden Teil ab, sobald ein weiterer Eintrag dazukommt, und der Bestand wird nie fertig");
  assert.equal(DEPLOY.concurrency.queue, "max", "ohne queue: max am Job staging bricht ein wartender Deploy den wartenden Teil ab");
});

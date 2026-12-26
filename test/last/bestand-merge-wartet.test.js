import assert from "node:assert/strict";
import { test } from "node:test";

import { STUFEN, teileVon } from "../../scripts/last/bestand-stufen.mjs";
import { STAGING_TAKTE } from "../../tools/deploy-weg/takt.mjs";
import { EREIGNISSE, brichtAb, gruppe, workflow } from "../helpers/workflow-ausdruck.js";

const BESTAND = workflow("bestand.yml");
const STAGING = workflow("staging.yml");
const DEPLOY = STAGING.jobs.staging;
const VORBEREITEN = BESTAND.jobs.vorbereiten;
const LASTLAUF = STAGING.jobs.lastlauf;
const HANDSTART_LASTLAUF = { github: { event_name: "workflow_dispatch" }, inputs: { lastlauf: true, art: "last" } };
const MS_JE_MINUTE = 60_000;
const AUSLIEFERBARE_DIENSTE = 2;
const FRIST_OHNE_AUSLIEFERN_MIN = 15;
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

test("Laeuft ein Lastlauf, wartet das Vorbereiten des Bestands, bis Staging frei ist, und keiner bricht den anderen ab, auch wenn weitere warten", () => {
  const kontext = { github: { event_name: "workflow_dispatch" }, inputs: { bestand: "S1" } };
  const { concurrency } = VORBEREITEN;
  assert.ok(concurrency, "der Job vorbereiten belegt Staging nicht: er liefert aus und setzt die Abfragestatistik zurueck und traefe damit einen laufenden Lastlauf");
  assert.equal(gruppe(concurrency, kontext), gruppe(LASTLAUF.concurrency, HANDSTART_LASTLAUF));
  assert.equal(brichtAb(concurrency, kontext), false, "das Vorbereiten darf den laufenden Lastlauf nicht abbrechen");
  assert.equal(brichtAb(LASTLAUF.concurrency, HANDSTART_LASTLAUF), false, "der Lastlauf darf das laufende Vorbereiten nicht abbrechen");
  assert.equal(concurrency.queue, "max", "ohne queue: max bricht GitHub das wartende Vorbereiten ab, sobald ein weiterer Eintrag dazukommt");
});

test("Die Frist des Vorbereitens reicht, um Ersatz-Server und Staging nacheinander auszuliefern und danach den Bestand zu zaehlen", () => {
  const ausliefernMin = (AUSLIEFERBARE_DIENSTE * STAGING_TAKTE.schutzgrenzeMs) / MS_JE_MINUTE;
  assert.ok(VORBEREITEN["timeout-minutes"] >= ausliefernMin + FRIST_OHNE_AUSLIEFERN_MIN, `Frist ${VORBEREITEN["timeout-minutes"]} min fuer bis zu ${ausliefernMin} min Ausliefern und ${FRIST_OHNE_AUSLIEFERN_MIN} min fuer alles andere`);
});

test("Zwischen zwei Teilen des Bestands ist Staging frei: nur der einzelne Teil belegt es, nicht der ganze Lauf", () => {
  const belegt = gruppe(belegungDesTeils(), kontextDesTeils("S2", 0));
  assert.notEqual(gruppe(BESTAND.concurrency, kontextDesTeils("S2", 0)), belegt, "belegt der ganze Lauf Staging, wartet ein Merge bis zum Ende aller Teile, und die Teile warten auf den eigenen Lauf");
  assert.equal(BESTAND.jobs.abschliessen.concurrency, undefined, "der Job abschliessen legt nichts an und darf keinen Deploy aufhalten");
});

test("Ein Teil des Bestands, der auf Staging wartet, geht durch weitere Merges nicht verloren", () => {
  assert.equal(belegungDesTeils().queue, "max", "ohne queue: max am Job anlegen bricht GitHub den wartenden Teil ab, sobald ein weiterer Eintrag dazukommt, und der Bestand wird nie fertig");
  assert.equal(DEPLOY.concurrency.queue, "max", "ohne queue: max am Job staging bricht ein wartender Deploy den wartenden Teil ab");
});

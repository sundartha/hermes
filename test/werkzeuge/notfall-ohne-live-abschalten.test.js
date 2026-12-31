import assert from "node:assert/strict";
import { test } from "node:test";

import { brichtAb, laeuft, workflow } from "../helpers/workflow-ausdruck.js";

const NOTFALL = workflow("notfall.yml");
const ERLAUBT = Object.freeze({ actor: "Antonio20045", triggering_actor: "jonas986", ref: "refs/heads/master" });
const START = Object.freeze({ event_name: "workflow_dispatch", ...ERLAUBT });

const LAEUFT_BEI = [
  ["zurueckrollen", "zurueckrollen"],
  ["anrufpause", "anrufe-pausieren"],
  ["anrufpause", "anrufe-freigeben"],
];

for (const [name, aktion] of LAEUFT_BEI) {
  const job = NOTFALL.jobs[name];
  const startet = (abweichung, gewaehlt = aktion) => laeuft(job.if, { github: { ...START, ...abweichung }, inputs: { aktion: gewaehlt } });

  test(`Notfall: ${aktion} läuft auf master für beide Betreiber, egal wer von ihnen den Lauf erneut startet`, () => {
    assert.equal(startet({}), true, "Antonio20045 startet, jonas986 startet erneut");
    assert.equal(startet({ actor: "jonas986", triggering_actor: "Antonio20045" }), true, "jonas986 startet, Antonio20045 startet erneut");
  });

  for (const [wer, abweichung] of [
    ["jemand anderes den Lauf ausgelöst hat", { actor: "fremd" }],
    ["jemand anderes den Lauf eines Betreibers erneut startet", { triggering_actor: "fremd" }],
    ["der Lauf auf einem anderen Zweig startet", { ref: "refs/heads/probe" }],
  ]) {
    test(`Notfall: ${aktion} läuft nicht, wenn ${wer}`, () => {
      assert.equal(startet(abweichung), false);
    });
  }
}

for (const [name, andereAktion] of [
  ["zurueckrollen", "anrufe-pausieren"],
  ["zurueckrollen", "anrufe-freigeben"],
  ["anrufpause", "zurueckrollen"],
]) {
  test(`Notfall: der Job ${name} läuft nicht, wenn ${andereAktion} gewählt ist`, () => {
    assert.equal(laeuft(NOTFALL.jobs[name].if, { github: START, inputs: { aktion: andereAktion } }), false);
  });
}

for (const name of ["zurueckrollen", "anrufpause"]) {
  const job = NOTFALL.jobs[name];

  test(`Notfall: der Job ${name} bekommt nur in der Umgebung produktion seine Geheimnisse und darf im Repo nur lesen`, () => {
    assert.equal(job.environment, "produktion");
    assert.deepEqual(job.permissions, { contents: "read" });
  });

  test(`Notfall: der Job ${name} startet sofort und wird von einem weiteren Notfall-Lauf nicht abgebrochen`, () => {
    assert.equal(job.needs, undefined, "er wartet auf keinen anderen Job");
    assert.equal(brichtAb(job.concurrency, { github: START, inputs: {} }), false);
  });
}

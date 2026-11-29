import assert from "node:assert/strict";
import test from "node:test";

import { bisEreignis } from "../anrufe/hermes-mit-postgres.js";

const NIE_GENUG_NACH = 200;
const ABBRUCH_BEI_LESUNG = 3;

function zaehlendesLesen(zumAbbruch) {
  let gelesen = 0;
  const lies = async () => {
    gelesen += 1;
    assert.ok(gelesen < NIE_GENUG_NACH, "bisEreignis hat den Abbruch nicht bemerkt");
    if (gelesen === ABBRUCH_BEI_LESUNG) zumAbbruch?.();
    return { gelesen };
  };
  return { lies, anzahl: () => gelesen };
}

test("bisEreignis: Abbruch waehrend des Wartens wirft den zuletzt gelesenen Stand", async () => {
  const abbruch = new AbortController();
  const { lies } = zaehlendesLesen(() => abbruch.abort());
  await assert.rejects(
    bisEreignis(lies, () => false, { signal: abbruch.signal }),
    (fehler) => fehler.message.includes(JSON.stringify({ gelesen: ABBRUCH_BEI_LESUNG })),
  );
});

test("bisEreignis: ein schon abgebrochenes Signal wirft nach der ersten Lesung ohne Takt", async () => {
  const abbruch = new AbortController();
  abbruch.abort();
  const { lies, anzahl } = zaehlendesLesen();
  await assert.rejects(
    bisEreignis(lies, () => false, { signal: abbruch.signal }),
    (fehler) => fehler.message.includes(JSON.stringify({ gelesen: 1 })),
  );
  assert.equal(anzahl(), 1);
});

test("bisEreignis: erfuellt der Stand vor dem Abbruch, kommt er zurueck; ohne Signal wie bisher", async () => {
  const abbruch = new AbortController();
  const mitSignal = zaehlendesLesen();
  assert.deepEqual(await bisEreignis(mitSignal.lies, (stand) => stand.gelesen === 2, { signal: abbruch.signal }), { gelesen: 2 });
  const ohneSignal = zaehlendesLesen();
  assert.deepEqual(await bisEreignis(ohneSignal.lies, (stand) => stand.gelesen === 2), { gelesen: 2 });
});

test("bisEreignis: ein bereits erfuellter Stand gilt auch bei abgebrochenem Signal", async () => {
  const abbruch = new AbortController();
  abbruch.abort();
  const { lies } = zaehlendesLesen();
  assert.deepEqual(await bisEreignis(lies, () => true, { signal: abbruch.signal }), { gelesen: 1 });
});

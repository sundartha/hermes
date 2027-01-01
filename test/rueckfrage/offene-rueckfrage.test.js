import assert from "node:assert/strict";
import { test } from "node:test";

import { offeneRueckfrage } from "../../src/begriffe/rueckfrage.ts";

const gestellt = (id, seq, status) => ({
  id,
  seq,
  status,
  questions: ["Passt Donnerstag?"],
  askedAt: "2026-12-08T09:50:00.000Z",
  answeredAt: null,
  answeredFacts: 0,
});
const C0_BEANTWORTET_C1_UND_C2_OFFEN = [gestellt("c0", 0, "answered"), gestellt("c1", 1, "open"), gestellt("c2", 2, "open")];

for (const { lage, nachKennung, erwartet } of [
  { lage: "kennt der Auftraggeber noch keine Rückfrage, bekommt er die älteste offene", nachKennung: null, erwartet: "c1" },
  { lage: "kennt er c1, bekommt er die nächste offene", nachKennung: "c1", erwartet: "c2" },
  { lage: "kennt er die letzte, bekommt er keine", nachKennung: "c2", erwartet: null },
  { lage: "ist seine Kennung leer, bekommt er die älteste offene", nachKennung: "", erwartet: "c1" },
  { lage: "fehlt seiner Kennung die Nummer, bekommt er die älteste offene", nachKennung: "c", erwartet: "c1" },
  { lage: "ist seine Kennung ein fremdes Wort, bekommt er die älteste offene", nachKennung: "xyz", erwartet: "c1" },
  { lage: "ist die Nummer seiner Kennung negativ, bekommt er die älteste offene", nachKennung: "c-1", erwartet: "c1" },
  { lage: "ist die Nummer seiner Kennung ein Buchstabe, bekommt er die älteste offene", nachKennung: "cX", erwartet: "c1" },
  { lage: "fehlt seiner Kennung das c, bekommt er die älteste offene", nachKennung: "9", erwartet: "c1" },
  { lage: "steht vor seiner Kennung noch etwas, bekommt er die älteste offene", nachKennung: "xc1", erwartet: "c1" },
])
  test(`Offene Rückfrage nach ${JSON.stringify(nachKennung)}: ${lage}`, () => {
    assert.equal(offeneRueckfrage(C0_BEANTWORTET_C1_UND_C2_OFFEN, nachKennung)?.id ?? null, erwartet);
  });

test("Kennt der Auftraggeber die elfte Rückfrage eines Anrufs, bekommt er die zwölfte und nicht noch einmal die elfte", () => {
  const elfteUndZwoelfteOffen = [gestellt("c10", 10, "open"), gestellt("c11", 11, "open")];
  assert.equal(offeneRueckfrage(elfteUndZwoelfteOffen, "c10")?.id, "c11");
});

test("Hat der Sprachagent in einem Anruf nie etwas gefragt, gibt es keine offene Rückfrage", () => {
  assert.equal(offeneRueckfrage(null, null), null);
});

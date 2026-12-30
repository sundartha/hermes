import assert from "node:assert/strict";
import { test } from "node:test";

import * as kundenkennzahlen from "../../src/store/kundenkennzahlen-sql.ts";
import { neueHermesDatenbank } from "../pg-helpers.js";

const db = await neueHermesDatenbank();

const faelle = ({ merkmal = "grund", auspraegung, vonKunde, bisKunde, jeKunde = 1 }) =>
  `SELECT '${merkmal}' AS merkmal, '${auspraegung}' AS auspraegung, 'kunde-' || nummer AS kunde, 1 AS wert
   FROM generate_series(${vonKunde}, ${bisKunde}) AS nummer, generate_series(1, ${jeKunde})`;

async function sichtbareGruppen(gruppen) {
  const { rows } = await db.query(`SELECT merkmal, gruppe, count(DISTINCT kunde)::int AS kunden, sum(wert)::int AS faelle
    FROM (${kundenkennzahlen.geschuetzteGruppen(gruppen.map(faelle).join(" UNION ALL "))}) AS geschuetzt
    GROUP BY merkmal, gruppe ORDER BY merkmal, gruppe`);
  return rows.map((zeile) => `${zeile.merkmal} ${zeile.gruppe}: ${zeile.kunden} Kunden, ${zeile.faelle} Fälle`);
}

const A_MIT_ZEHN = { auspraegung: "A", vonKunde: 1, bisKunde: 10 };

for (const { bestand, bleibt, gruppen, sichtbar } of [
  { bestand: "A mit zehn Kunden", bleibt: "A ist sichtbar", gruppen: [A_MIT_ZEHN], sichtbar: ["grund A: 10 Kunden, 10 Fälle"] },
  { bestand: "A mit zehn und B mit neun Kunden", bleibt: "nur A ist sichtbar", gruppen: [A_MIT_ZEHN, { auspraegung: "B", vonKunde: 11, bisKunde: 19 }], sichtbar: ["grund A: 10 Kunden, 10 Fälle"] },
  { bestand: "B mit neun Kunden und je zwei Fällen", bleibt: "nichts ist sichtbar", gruppen: [{ auspraegung: "B", vonKunde: 1, bisKunde: 9, jeKunde: 2 }], sichtbar: [] },
  {
    bestand: "A mit zehn, B mit sechs und C mit fünf verschiedenen Kunden", bleibt: "B und C stehen zusammen unter „andere“",
    gruppen: [A_MIT_ZEHN, { auspraegung: "B", vonKunde: 11, bisKunde: 16 }, { auspraegung: "C", vonKunde: 17, bisKunde: 21 }],
    sichtbar: ["grund A: 10 Kunden, 10 Fälle", "grund andere: 11 Kunden, 11 Fälle"],
  },
  {
    bestand: "B mit sechs und C mit vier verschiedenen Kunden", bleibt: "beide stehen zusammen unter „andere“",
    gruppen: [{ auspraegung: "B", vonKunde: 1, bisKunde: 6 }, { auspraegung: "C", vonKunde: 7, bisKunde: 10 }],
    sichtbar: ["grund andere: 10 Kunden, 10 Fälle"],
  },
  {
    bestand: "A mit zehn Kunden, B und C mit denselben sechs", bleibt: "nur A ist sichtbar",
    gruppen: [A_MIT_ZEHN, { auspraegung: "B", vonKunde: 11, bisKunde: 16 }, { auspraegung: "C", vonKunde: 11, bisKunde: 16 }],
    sichtbar: ["grund A: 10 Kunden, 10 Fälle"],
  },
  {
    bestand: "je sechs verschiedene Kunden bei zwei verschiedenen Merkmalen", bleibt: "nichts ist sichtbar, denn Merkmale werden nicht vermischt",
    gruppen: [{ merkmal: "grund", auspraegung: "B", vonKunde: 1, bisKunde: 6 }, { merkmal: "sprache", auspraegung: "C", vonKunde: 7, bisKunde: 12 }],
    sichtbar: [],
  },
]) {
  test(`Schutz kleiner Gruppen, ${bestand}: ${bleibt}`, async () => {
    assert.deepEqual(await sichtbareGruppen(gruppen), sichtbar);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import * as kundenkennzahlen from "../../src/betrieb/kundenkennzahlen.ts";

const ZAEHLBEGINN = new Date("2027-01-04T00:00:00.000Z");

const FAELLE = [
  { lage: "Vor dem Ende der ersten Woche", jetzt: "2027-01-10T23:59:59.000Z", tage: 30, erledigt: [], offen: [] },
  { lage: "Genau am Ende der ersten Woche", jetzt: "2027-01-11T00:00:00.000Z", tage: 30, erledigt: [], offen: ["2027-01-04"] },
  { lage: "Nach zwei ausgefallenen Wochen", jetzt: "2027-01-27T10:00:00.000Z", tage: 30, erledigt: ["2027-01-04"], offen: ["2027-01-11", "2027-01-18"] },
  { lage: "Fehlt nur eine Woche mittendrin,", jetzt: "2027-01-27T10:00:00.000Z", tage: 30, erledigt: ["2027-01-04", "2027-01-18"], offen: ["2027-01-11"] },
  { lage: "Sind alle beendeten Wochen festgehalten,", jetzt: "2027-01-20T10:00:00.000Z", tage: 30, erledigt: ["2027-01-04", "2027-01-11"], offen: [] },
  { lage: "Genau 30 Tage nach Beginn der Woche vom 11. Januar", jetzt: "2027-02-10T00:00:00.000Z", tage: 30, erledigt: ["2027-01-18", "2027-01-25"], offen: ["2027-01-11", "2027-02-01"] },
  { lage: "Eine Sekunde später, wenn Anrufe dieser Woche schon gelöscht sein können,", jetzt: "2027-02-10T00:00:01.000Z", tage: 30, erledigt: ["2027-01-18", "2027-01-25"], offen: ["2027-02-01"] },
  { lage: "Werden Anrufe nie gelöscht (0 Tage),", jetzt: "2027-02-24T10:00:00.000Z", tage: 0, erledigt: ["2027-01-18", "2027-01-25", "2027-02-01"], offen: ["2027-01-04", "2027-01-11", "2027-02-08", "2027-02-15"] },
];

for (const { lage, jetzt, tage, erledigt, offen } of FAELLE) {
  test(`${lage} sind ${offen.length} Wochen festzuhalten: ${offen.join(", ") || "keine"}`, () => {
    const wochen = kundenkennzahlen.offeneWochen({ zaehlbeginn: ZAEHLBEGINN, jetzt: new Date(jetzt), aufbewahrungTage: tage, erledigt });

    assert.deepEqual(wochen.map(({ beginn }) => beginn.toISOString().slice(0, 10)), offen);
  });
}

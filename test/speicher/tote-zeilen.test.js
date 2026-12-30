import assert from "node:assert/strict";
import { test } from "node:test";

import { toteZeilen } from "../../src/store/tote-zeilen.ts";

const FAELLE = [
  {
    fall: "Die Hälfte der Zeilen einer von zwei großen Tabellen ist tot: Sie steht mit 50 % neben dem Anteil über alle Tabellen",
    tabellen: [{ tabelle: "a", lebend: 1000, tot: 1000 }, { tabelle: "b", lebend: 3000, tot: 0 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0.2, tot: 1000, zeilen: 5000 }, { tabelle: "a", anteil: 0.5, tot: 1000, zeilen: 2000 }],
  },
  {
    fall: "Am stärksten betroffen ist die Tabelle mit dem höchsten Anteil, nicht die mit den meisten toten Zeilen",
    tabellen: [{ tabelle: "b", lebend: 6000, tot: 2000 }, { tabelle: "a", lebend: 1000, tot: 1000 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0.3, tot: 3000, zeilen: 10_000 }, { tabelle: "a", anteil: 0.5, tot: 1000, zeilen: 2000 }],
  },
  {
    fall: "Eine kleine Tabelle neben einer großen zählt in keinem der beiden Einträge, auch wenn fast alle ihre Zeilen tot sind",
    tabellen: [{ tabelle: "klein", lebend: 10, tot: 900 }, { tabelle: "a", lebend: 1500, tot: 500 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0.25, tot: 500, zeilen: 2000 }, { tabelle: "a", anteil: 0.25, tot: 500, zeilen: 2000 }],
  },
  {
    fall: "Eine Tabelle mit 999 lebenden und toten Zeilen zählt nicht",
    tabellen: [{ tabelle: "a", lebend: 500, tot: 499 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0, tot: 0, zeilen: 0 }],
  },
  {
    fall: "Eine Tabelle mit 1.000 lebenden und toten Zeilen zählt",
    tabellen: [{ tabelle: "a", lebend: 500, tot: 500 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0.5, tot: 500, zeilen: 1000 }, { tabelle: "a", anteil: 0.5, tot: 500, zeilen: 1000 }],
  },
  {
    fall: "Wenige lebende und sehr viele tote Zeilen zählen, denn hier räumt Postgres nicht auf",
    tabellen: [{ tabelle: "a", lebend: 10, tot: 990 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0.99, tot: 990, zeilen: 1000 }, { tabelle: "a", anteil: 0.99, tot: 990, zeilen: 1000 }],
  },
  {
    fall: "Ohne tote Zeilen gibt es keine am stärksten betroffene Tabelle",
    tabellen: [{ tabelle: "a", lebend: 1000, tot: 0 }, { tabelle: "b", lebend: 2000, tot: 0 }],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0, tot: 0, zeilen: 3000 }],
  },
  {
    fall: "Ohne Tabellen ist der Anteil 0 % bei 0 Zeilen",
    tabellen: [],
    erwartet: [{ tabelle: "alle Tabellen", anteil: 0, tot: 0, zeilen: 0 }],
  },
];

for (const { fall, tabellen, erwartet } of FAELLE) {
  test(fall, () => {
    assert.deepEqual(toteZeilen(tabellen), erwartet);
  });
}

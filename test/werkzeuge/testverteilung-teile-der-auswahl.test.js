import assert from "node:assert/strict";
import { test } from "node:test";

import { teileFuerAuswahl } from "../../tools/testverteilung.mjs";

const BESTAND = Array.from({ length: 100 }, (_, nummer) => `test/t${nummer}.test.js`);

function dauernVon(dateien, ms) {
  return Object.fromEntries(dateien.map((datei) => [datei, ms]));
}

const ALLE_1000_MS = dauernVon(BESTAND, 1000);

for (const { gewaehlt, auswahl, dauern, teile } of [
  { gewaehlt: 5, auswahl: "5 von 100 gleich langen Dateien", dauern: ALLE_1000_MS, teile: 2 },
  { gewaehlt: 1, auswahl: "1 von 100 gleich langen Dateien", dauern: ALLE_1000_MS, teile: 1 },
  { gewaehlt: 10, auswahl: "10 von 100 gleich langen Dateien", dauern: ALLE_1000_MS, teile: 4 },
  { gewaehlt: 100, auswahl: "100 von 100 gleich langen Dateien", dauern: ALLE_1000_MS, teile: 40 },
  { gewaehlt: 0, auswahl: "0 von 100 Dateien", dauern: ALLE_1000_MS, teile: 0 },
  { gewaehlt: 2, auswahl: "2 Dateien, jede zehnmal so lang wie die übrigen: nie mehr Teile als Dateien", dauern: { ...ALLE_1000_MS, ...dauernVon(BESTAND.slice(0, 2), 10_000) }, teile: 2 },
  { gewaehlt: 5, auswahl: "5 von 100 Dateien, und keine Dauer ist bekannt", dauern: {}, teile: 2 },
  { gewaehlt: 4, auswahl: "4 Dateien, davon 1 ohne Messwert, die übrigen gleich lang", dauern: dauernVon(BESTAND.slice(1), 1000), teile: 2 },
  { gewaehlt: 5, auswahl: "5 neue Dateien ohne Messwert zählen so viel wie die übrigen gleich langen", dauern: dauernVon(BESTAND.slice(5), 1000), teile: 2 },
  { gewaehlt: 10, auswahl: "10 Dateien, 1 davon lang und 9 ohne Messwert: Die 9 zählen mit dem Median aller Dateien, nicht der Auswahl", dauern: { ...dauernVon(BESTAND.slice(10), 1000), "test/t0.test.js": 10_000 }, teile: 7 },
  { gewaehlt: 5, auswahl: "5 von 100 gleich langen Dateien, und Dauern der Website-Tests liegen daneben", dauern: { ...ALLE_1000_MS, "apps/web/test/seite.test.js": 900_000 }, teile: 2 },
]) {
  test(`So viele Test-Jobs wie Anteil an der Arbeit: ${auswahl} → ${teile}`, () => {
    const dateien = BESTAND.slice(0, gewaehlt);
    assert.equal(teileFuerAuswahl(dateien, dauern, { bestand: BESTAND, teile: 40 }), teile);
  });
}

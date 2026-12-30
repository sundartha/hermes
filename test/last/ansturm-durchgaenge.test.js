import assert from "node:assert/strict";
import test from "node:test";

import { fasseDurchgaengeZusammen } from "../../scripts/last/ansturm-lauf.mjs";

const gueltig = (angekommen) => ({ gueltig: true, angekommen });
const ungueltig = (angekommen) => ({ gueltig: false, grund: "Lasttreiber mit 92 % CPU", angekommen });

for (const [fall, durchgaenge, erwartet] of [
  ["900, 910, 920, 905 und 915 Käufer sind im Durchschnitt 910 mit Abstand 20", [900, 910, 920, 905, 915].map(gueltig), { gueltig: true, durchschnitt: 910, abstand: 20 }],
  ["zwei ungültige mit je 10 Käufern ändern Durchschnitt und Abstand nicht", [gueltig(900), ungueltig(10), gueltig(910), ungueltig(10), gueltig(920)], { gueltig: true, durchschnitt: 910, abstand: 20 }],
  ["1, 1, 2, 1 und 1 Käufer sind im Durchschnitt 1,2 mit Abstand 1", [1, 1, 2, 1, 1].map(gueltig), { gueltig: true, durchschnitt: 1.2, abstand: 1 }],
  ["der Durchschnitt 900,333… wird auf 900,3 gerundet", [gueltig(900), gueltig(900), gueltig(901), ungueltig(10), ungueltig(10)], { gueltig: true, durchschnitt: 900.3, abstand: 1 }],
  ["kommt nie jemand an, sind Durchschnitt und Abstand 0", [0, 0, 0, 0, 0].map(gueltig), { gueltig: true, durchschnitt: 0, abstand: 0 }],
]) {
  test(`Fünf Durchgänge des Ansturms: ${fall}`, () => {
    const { gueltig: istGueltig, durchschnitt, abstand } = fasseDurchgaengeZusammen(durchgaenge);
    assert.deepEqual({ gueltig: istGueltig, durchschnitt, abstand }, erwartet);
  });
}

test("Fünf Durchgänge des Ansturms: mit nur zwei gültigen ist der ganze Lauf ungültig", () => {
  assert.equal(fasseDurchgaengeZusammen([gueltig(900), gueltig(910), ungueltig(10), ungueltig(10), ungueltig(10)]).gueltig, false);
});

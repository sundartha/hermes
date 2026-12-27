import assert from "node:assert/strict";
import { test } from "node:test";

import { codePaar, mutantErgebnis } from "../../tools/mutation-ergebnis.mjs";

const ERGEBNISSE = [
  [{ passend: 872, geprueft: 872, ausgeschlossen: 0, frist: false }, "überlebt", true],
  [{ passend: 0, geprueft: 0, ausgeschlossen: 0, frist: false }, "überlebt", true],
  [{ passend: 872, geprueft: 159, ausgeschlossen: 0, frist: false }, "nicht zu Ende geprüft, 159 von 872 Tests", true],
  [{ passend: 872, geprueft: 870, ausgeschlossen: 2, frist: false }, "nicht zu Ende geprüft, 870 von 872 Tests, 2 ausgeschlossen, weil schon ohne Fehler rot", true],
  [{ passend: 2, geprueft: 0, ausgeschlossen: 2, frist: false }, "nicht zu Ende geprüft, 0 von 2 Tests, 2 ausgeschlossen, weil schon ohne Fehler rot", true],
  [{ passend: 872, geprueft: 40, ausgeschlossen: 0, frist: true }, "nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen", false],
  [{ passend: 872, geprueft: 40, ausgeschlossen: 2, frist: true }, "nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen, 2 ausgeschlossen, weil schon ohne Fehler rot", false],
];

for (const [lauf, ergebnis, unbemerkt] of ERGEBNISSE) {
  test(`Ein nicht getöteter Fehler mit ${lauf.geprueft} von ${lauf.passend} Tests, ${lauf.ausgeschlossen} ausgeschlossen, Frist ${lauf.frist ? "abgelaufen" : "eingehalten"}, heißt „${ergebnis}“`, () => {
    assert.deepEqual(mutantErgebnis(lauf), { ergebnis, unbemerkt });
  });
}

const x = (anzahl) => "x".repeat(anzahl);
const y = (anzahl) => "y".repeat(anzahl);

const CODE = [
  ["Umbrüche und Einrückung werden zu einem Leerzeichen", ["if (a) {\n    b();\n\t}", "{}"], ["if (a) { b(); }", "{}"]],
  ["genau 80 Zeichen bleiben ganz", [x(80), "{}"], [x(80), "{}"]],
  ["81 Zeichen werden auf 80 gekürzt", [x(81), "{}"], [`${x(80)}…`, "{}"]],
  ["ist nur der geänderte Code zu lang, wird er gekürzt", ["{}", x(300)], ["{}", `${x(80)}…`]],
  ["liegt der Unterschied am 60. Zeichen, beginnt der Ausschnitt am Anfang", [`${x(59)}a${y(41)}`, `${x(59)}b${y(41)}`], [`${x(59)}a${y(20)}…`, `${x(59)}b${y(20)}…`]],
  ["liegt der Unterschied am 61. Zeichen, beginnt der Ausschnitt 20 Zeichen davor", [`${x(60)}a${y(40)}`, `${x(60)}b${y(40)}`], [`…${x(20)}a${y(40)}`, `…${x(20)}b${y(40)}`]],
  ["ein Unterschied nach 200 gleichen Zeichen bleibt sichtbar", [`${x(200)}a`, `${x(200)}b`], [`…${x(20)}a`, `…${x(20)}b`]],
  ["fehlt vorn und hinten etwas, stehen auf beiden Seiten Auslassungspunkte", [`${x(100)}a${y(100)}`, `${x(100)}b${y(100)}`], [`…${x(20)}a${y(59)}…`, `…${x(20)}b${y(59)}…`]],
  ["ein Emoji zählt als ein Zeichen und wird nicht zerteilt", [`x${"😀".repeat(80)}`, "{}"], [`x${"😀".repeat(79)}…`, "{}"]],
];

for (const [fall, [original, ersatz], [originalKurz, ersatzKurz]] of CODE) {
  test(`Ursprünglicher und geänderter Code im Issue: ${fall}`, () => {
    assert.deepEqual(codePaar(original, ersatz), { original: originalKurz, ersatz: ersatzKurz });
  });
}

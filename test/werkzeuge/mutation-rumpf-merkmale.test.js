import assert from "node:assert/strict";
import { test } from "node:test";

import { gelaufen, IM_TESTLAUF, mitProbe, mutation, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const FRUEHERE = [1, 2, 3, 4, 5].map((nummer) => `test/a${nummer}.test.js`);
const TREFFER = "test/z-treffer.test.js";

const testlauf = (bemerkt) => `import { gemerkteLaeufe, merkeLauf, mitFehler, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
merkeLauf();
const fruehereGestartet = () => new Set(gemerkteLaeufe().map((lauf) => lauf.testdatei).filter((datei) => datei.startsWith("test/a"))).size;
const bisFruehereGestartet = (anzahl) => new Promise((gestartet) => { const takt = setInterval(() => fruehereGestartet() >= anzahl && (clearInterval(takt), gestartet()), 10); });
if (mitFehler()) await bisFruehereGestartet(testdatei === "${TREFFER}" ? 3 : 4);
process.exitCode = ${bemerkt} && mitFehler() && testdatei === "${TREFFER}" ? 1 : 0;
`;

const GELEERTER_RUMPF = { quelle: 'export function drei() {\n  melde(\n    ["rumpf-merkmal"],\n  );\n}\n', stelle: "src/quelle.mjs:1", merkmal: "rumpf-merkmal" };
const GELEERTER_TEXT = { quelle: 'export const drei = "zeilen-merkmal";\n', stelle: "src/quelle.mjs:1", merkmal: "zeilen-merkmal" };

const liste = (rechnung) => ["export const liste = [", '  "fern-davor",', '  "nah-davor",', "  0,", "  0,", "  0,", "  0,", `  ${rechnung},`, "  0,", "  0,", "  0,", "  0,", '  "nah-danach",', '  "fern-danach",', "];", ""].join("\n");
const FEHLER_OHNE_EIGENEN_TEXT = { vorher: liste("0"), quelle: liste("1 + 2"), stelle: "src/quelle.mjs:8" };
const nurInJson = (merkmal) => ({ ...Object.fromEntries(FRUEHERE.map((datei) => [datei, '// prüft "fern-davor" und "fern-danach"\n'])), [TREFFER]: '// vergleicht mit "test/texte.json"\n', "test/texte.json": JSON.stringify([merkmal]) });

async function ersterFehler({ vorher = "export {};\n", quelle, merkmal, dateien = {} }, bemerkt) {
  const testdateien = { ...Object.fromEntries(FRUEHERE.map((datei) => [datei, ""])), [TREFFER]: `// prüft "${merkmal}"\n`, ...dateien };
  return mitProbe({ vorher: { "src/quelle.mjs": vorher, [TESTLAUF]: testlauf(bemerkt), ...testdateien }, nachher: { "src/quelle.mjs": quelle } }, async (probe) => {
    const { ergebnisse } = await mutation(probe, { umgebung: { TEIL: "0", TEILE: "20" } });
    assert.equal(ergebnisse.length, 1);
    const [{ stelle, ergebnis, test: toeter, laeufe }] = ergebnisse;
    return { urteil: { stelle, ergebnis, test: toeter, laeufe }, dateien: [...new Set(gelaufen(probe).map(({ testdatei }) => testdatei))].sort() };
  });
}

for (const [fall, fehler] of [["Der Text im geleerten Funktionsrumpf", GELEERTER_RUMPF], ["Die Zeile des Fehlers", GELEERTER_TEXT]]) {
  test(`${fall} bestimmt die Reihenfolge: Die Testdatei mit „${fehler.merkmal}“ läuft vor vier früheren Namen`, ZEITGRENZE, async () => {
    const { urteil, dateien } = await ersterFehler(fehler, true);
    assert.deepEqual(urteil, { stelle: fehler.stelle, ergebnis: "getötet", test: TREFFER, laeufe: 5 });
    assert.deepEqual(dateien, [...FRUEHERE.slice(0, 3), TREFFER]);
  });
}

for (const [fall, merkmal] of [["fünf Zeilen davor", "nah-davor"], ["fünf Zeilen danach", "nah-danach"]]) {
  test(`Hat die Zeile des Fehlers keinen eigenen Text, läuft der Test früh, dessen JSON-Datei den Text ${fall} enthält; Text sechs Zeilen entfernt zählt nicht`, ZEITGRENZE, async () => {
    const { urteil, dateien } = await ersterFehler({ ...FEHLER_OHNE_EIGENEN_TEXT, dateien: nurInJson(merkmal) }, true);
    assert.deepEqual(urteil, { stelle: FEHLER_OHNE_EIGENEN_TEXT.stelle, ergebnis: "getötet", test: TREFFER, laeufe: 5 });
    assert.deepEqual(dateien, [...FRUEHERE.slice(0, 3), TREFFER]);
  });
}

test("Bemerkt keine Testdatei den geleerten Rumpf, überlebt der Fehler und alle Dateien sind gelaufen", ZEITGRENZE, async () => {
  const { urteil, dateien } = await ersterFehler(GELEERTER_RUMPF, false);
  assert.deepEqual(urteil, { stelle: GELEERTER_RUMPF.stelle, ergebnis: "überlebt", test: "", laeufe: 6 });
  assert.deepEqual(dateien, [...FRUEHERE, TREFFER]);
});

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

async function ersterFehler({ quelle, merkmal }, bemerkt) {
  const testdateien = { ...Object.fromEntries(FRUEHERE.map((datei) => [datei, ""])), [TREFFER]: `// prüft "${merkmal}"\n` };
  return mitProbe({ vorher: { "src/quelle.mjs": "export {};\n", [TESTLAUF]: testlauf(bemerkt), ...testdateien }, nachher: { "src/quelle.mjs": quelle } }, async (probe) => {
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

test("Bemerkt keine Testdatei den geleerten Rumpf, überlebt der Fehler und alle Dateien sind gelaufen", ZEITGRENZE, async () => {
  const { urteil, dateien } = await ersterFehler(GELEERTER_RUMPF, false);
  assert.deepEqual(urteil, { stelle: GELEERTER_RUMPF.stelle, ergebnis: "überlebt", test: "", laeufe: 6 });
  assert.deepEqual(dateien, [...FRUEHERE, TREFFER]);
});

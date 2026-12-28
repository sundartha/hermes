import assert from "node:assert/strict";
import { test } from "node:test";

import { gelaufen, IM_TESTLAUF, legeAn, mitProbe, mutation, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const ZWEI_DRITTEL_DES_ZEITBUDGETS_MS = 2_000_000;
const ROT = "test/a-rot.test.js";
const ECHT = "test/echt.test.js";
const NUR_A_ROT_IST_ROT = `import { merkeLauf, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
merkeLauf();
process.exitCode = testdatei === "${ROT}" ? 1 : 0;
`;

test("Eine ohne Mutant rote Testdatei nimmt beim nächsten Fehler keiner anderen den Platz in der Auswahl weg, läuft nicht noch einmal und zählt nicht als geprüft", ZEITGRENZE, async () => {
  const vorher = { "src/quelle.mjs": "export {};\n", [ROT]: "", [ECHT]: "", [TESTLAUF]: NUR_A_ROT_IST_ROT };
  await mitProbe({ vorher, nachher: { "src/quelle.mjs": "export const eins = 1 + 1;\nexport const zwei = 2 + 2;\n" } }, async (probe) => {
    legeAn(probe.ablage, { "dauer-1.json": JSON.stringify({ [ROT]: ZWEI_DRITTEL_DES_ZEITBUDGETS_MS, [ECHT]: ZWEI_DRITTEL_DES_ZEITBUDGETS_MS }) });
    const { ergebnisse } = await mutation(probe, { umgebung: { MUTATION_ABDECKUNG: probe.ablage } });
    assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), [
      "nicht zu Ende geprüft, 0 von 2 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot",
      "nicht zu Ende geprüft, 1 von 2 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot",
    ]);
    const beimZweitenFehler = gelaufen(probe).filter(({ fehlerzeile }) => fehlerzeile === "export const zwei = 2 - 2;");
    assert.deepEqual(beimZweitenFehler.map(({ testdatei }) => testdatei), [ECHT]);
  });
});

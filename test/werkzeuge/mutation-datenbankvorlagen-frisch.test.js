import assert from "node:assert/strict";
import { test } from "node:test";

import { gemerkt, IM_TESTLAUF, mitProbe, mutation, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const IMMER_ROTER_TESTLAUF = `import { merke, mitFehler } from ${JSON.stringify(IM_TESTLAUF)};
merke("vorlagen.txt", \`\${mitFehler() ? "mit Fehler" : "Kontrolle"}: \${process.env.TESTVORLAGEN_FRISCH ?? "nicht gesetzt"}\`);
process.exitCode = 1;
`;
const VORHER = { "src/quelle.mjs": "export {};\n", "test/probe.test.js": "", [TESTLAUF]: IMMER_ROTER_TESTLAUF };
const NACHHER = { "src/quelle.mjs": "export const wert = true;\n" };

test("Der Mutationslauf lässt nur Testläufe mit eingebautem Fehler ihre Datenbankvorlagen frisch bauen, Kontrollläufe nutzen den Vorrat, auch wenn TESTVORLAGEN_FRISCH außen gesetzt ist", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: NACHHER }, async (probe) => {
    await mutation(probe, { umgebung: { TESTVORLAGEN_FRISCH: "von-aussen" } });
    assert.deepEqual(gemerkt(probe, "vorlagen.txt"), ["mit Fehler: 1", "Kontrolle: nicht gesetzt", "Kontrolle: nicht gesetzt"]);
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { gemerkt, IM_TESTLAUF, mitProbe, mutation, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const IMMER_ROTER_TESTLAUF = `import { merke, mitFehler } from ${JSON.stringify(IM_TESTLAUF)};
merke("vorlagen.txt", \`\${mitFehler() ? "mit Fehler" : "Kontrolle"}: \${process.env.TESTVORLAGEN_FRISCH ?? "nicht gesetzt"}\`);
process.exitCode = 1;
`;
const VORHER = { "src/quelle.mjs": "export {};\n", "test/probe.test.js": "", [TESTLAUF]: IMMER_ROTER_TESTLAUF };
const NACHHER = { "src/quelle.mjs": "export const wert = true;\n" };

for (const { fall, aussen } of [
  { fall: "ist TESTVORLAGEN_FRISCH außen nicht gesetzt", aussen: undefined },
  { fall: "ist TESTVORLAGEN_FRISCH außen gesetzt", aussen: "von-aussen" },
]) {
  test(`Der Mutationslauf lässt nur Testläufe mit eingebautem Fehler ihre Datenbankvorlagen frisch bauen, Kontrollläufe nutzen den Vorrat: ${fall}`, ZEITGRENZE, async () => {
    await mitProbe({ vorher: VORHER, nachher: NACHHER }, async (probe) => {
      await mutation(probe, { umgebung: { TESTVORLAGEN_FRISCH: aussen } });
      assert.deepEqual(gemerkt(probe, "vorlagen.txt"), ["mit Fehler: 1", "Kontrolle: nicht gesetzt", "Kontrolle: nicht gesetzt"]);
    });
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import { fehlerDesTeils, teileAnzahl } from "../../tools/pruefen.mjs";
import { mitProbe, mutation, zaehlen, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

for (const [mutanten, teile] of [
  [0, 1],
  [1, 1],
  [2, 1],
  [3, 2],
  [4, 2],
  [5, 3],
  [40, 20],
  [41, 20],
  [100, 20],
]) {
  test(`${mutanten} Mutanten ergeben ${teile} Teile: höchstens 2 je Teil, aber nie mehr als 20 Teile`, () => {
    assert.equal(teileAnzahl(mutanten), teile);
  });
}

for (const [mutanten, teile] of [[1, 1], [3, 2], [5, 3], [40, 20], [41, 20]]) {
  test(`${mutanten} Mutanten verteilen sich auf ${teile} Teile: jeder Teil bekommt mindestens einen, und keiner fehlt oder läuft doppelt`, () => {
    const alle = Array.from({ length: mutanten }, (_leer, nummer) => nummer);
    const jeTeil = Array.from({ length: teile }, (_leer, teil) => fehlerDesTeils(alle, { teil, teile }));
    assert.deepEqual(jeTeil.filter((eigene) => eigene.length === 0), []);
    assert.deepEqual(jeTeil.flat().toSorted((links, rechts) => links - rechts), alle);
  });
}

test("Mutationsprüfung mit 3 Mutanten: die Zählung meldet der CI 2 Teile, und die beiden Teile prüfen zusammen jeden Mutanten einmal", ZEITGRENZE, async () => {
  const dreiFehler = "export const a = true;\nexport const b = true;\nexport const c = true;\n";
  await mitProbe({ vorher: { "src/quelle.mjs": "export {};\n" }, nachher: { "src/quelle.mjs": dreiFehler } }, async (probe) => {
    const { stdout, githubOutput } = await zaehlen(probe);
    assert.equal(githubOutput, "teile=[1,2]\n");
    assert.match(stdout, /^3 Mutanten, 2 Teile$/m);
    const stellen = [];
    for (const teil of ["0", "1"]) stellen.push(...(await mutation(probe, { umgebung: { TEIL: teil, TEILE: "2" } })).ergebnisse.map(({ stelle }) => stelle));
    assert.deepEqual(stellen.toSorted(), ["src/quelle.mjs:1", "src/quelle.mjs:2", "src/quelle.mjs:3"]);
  });
});

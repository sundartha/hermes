import assert from "node:assert/strict";
import { test } from "node:test";

import { mitProbe, mutation, zaehlen, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const jeZeileEinFehler = (anzahl) => Array.from({ length: anzahl }, (leer, index) => `export const wert${index} = true;\n`).join("");
const mitFehlern = (anzahl, ablauf) => mitProbe({ vorher: { "src/quelle.mjs": "export {};\n" }, nachher: { "src/quelle.mjs": jeZeileEinFehler(anzahl) } }, ablauf);

for (const [mutanten, teile] of [
  [1, 1],
  [2, 1],
  [3, 2],
  [4, 2],
  [5, 3],
  [40, 20],
  [41, 20],
  [100, 20],
]) {
  test(`${mutanten} Mutanten ergeben ${teile} Teile bei höchstens 2 je Teil`, ZEITGRENZE, async () => {
    await mitFehlern(mutanten, async (probe) => {
      const { stdout, githubOutput } = await zaehlen(probe);
      assert.equal(githubOutput, `teile=${JSON.stringify(Array.from({ length: teile }, (leer, index) => index + 1))}\n`);
      assert.match(stdout, new RegExp(`^${mutanten} Mutanten, ${teile} Teile$`, "m"));
    });
  });
}

for (const [mutanten, teile] of [[3, 2], [5, 3], [40, 20], [41, 20]]) {
  test(`${mutanten} Mutanten verteilen sich auf ${teile} Teile, jeder Teil meldet mindestens einen und keiner doppelt`, ZEITGRENZE, async () => {
    await mitFehlern(mutanten, async (probe) => {
      const jeTeil = [];
      for (let teil = 0; teil < teile; teil += 1) jeTeil.push((await mutation(probe, { umgebung: { TEIL: String(teil), TEILE: String(teile) } })).ergebnisse.map(({ stelle }) => stelle));
      assert.deepEqual(jeTeil.map((stellen, teil) => ({ teil, leer: stellen.length === 0 })).filter(({ leer }) => leer), []);
      assert.deepEqual(jeTeil.flat().sort(), Array.from({ length: mutanten }, (leer, index) => `src/quelle.mjs:${index + 1}`).sort());
    });
  });
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const MINDEST = [22, 23, 5];
const lies = (datei) => readFileSync(datei, "utf8");
const untergrenze = (bereich) => {
  const treffer = /^>=(\d+)\.(\d+)\.(\d+) <27$/.exec(bereich);
  assert.ok(treffer, `engines.node hat die Form >=x.y.z <27: ${bereich}`);
  return treffer.slice(1).map(Number);
};
const mindestens = (version) => {
  for (let i = 0; i < 3; i += 1) {
    if (version[i] !== MINDEST[i]) return version[i] > MINDEST[i];
  }
  return true;
};

test("engines.node in package.json beginnt ab 22.23.5", () => {
  assert.ok(mindestens(untergrenze(JSON.parse(lies("package.json")).engines.node)));
});

test("CI, Hermes und Website verlangen dieselbe Node-Version", () => {
  const wurzel = JSON.parse(lies("package.json")).engines.node;
  assert.equal(JSON.parse(lies("apps/web/package.json")).engines.node, wurzel);
  assert.equal(`>=${lies(".nvmrc").trim()} <27`, wurzel);
});

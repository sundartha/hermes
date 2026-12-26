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

test(".nvmrc nennt eine Version ab 22.23.5", () => {
  const treffer = /^(\d+)\.(\d+)\.(\d+)\n?$/.exec(lies(".nvmrc"));
  assert.ok(treffer, ".nvmrc hat die Form x.y.z");
  assert.ok(mindestens(treffer.slice(1).map(Number)));
});

test("engines.node in package.json beginnt ab 22.23.5", () => {
  assert.ok(mindestens(untergrenze(JSON.parse(lies("package.json")).engines.node)));
});

test("engines.node in apps/web/package.json beginnt ab 22.23.5", () => {
  assert.ok(mindestens(untergrenze(JSON.parse(lies("apps/web/package.json")).engines.node)));
});

test("CI, Hermes und Website verlangen dieselbe Node-Version", () => {
  const wurzel = JSON.parse(lies("package.json")).engines.node;
  assert.equal(JSON.parse(lies("apps/web/package.json")).engines.node, wurzel);
  assert.equal(`>=${lies(".nvmrc").trim()} <27`, wurzel);
});

test("die Untergrenze 22.23.5 ist selbst erlaubt", () => {
  assert.ok(mindestens([22, 23, 5]));
  assert.ok(!mindestens([22, 23, 4]));
});

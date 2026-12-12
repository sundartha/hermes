import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CI = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
const ERKENNUNG = readFileSync(fileURLToPath(new URL("../../.github/workflows/node-erkennung.yml", import.meta.url)), "utf8");

function jobBlock(name, workflow = CI) {
  const zeilen = workflow.split("\n");
  const start = zeilen.findIndex((zeile) => zeile === `  ${name}:`);
  if (start < 0) return null;
  const ende = zeilen.findIndex((zeile, i) => i > start && /^ {2}\S/.test(zeile));
  return zeilen.slice(start, ende < 0 ? undefined : ende).join("\n");
}

function sammelNeeds() {
  const treffer = jobBlock("ci").match(/^ {4}needs: \[([^\]]*)\]/m);
  return treffer[1].split(",").map((eintrag) => eintrag.trim());
}

test("Die CI führt die Testsuite unter Node 26 aus, damit die Node-Erkennung die Zielversion findet", () => {
  const block = jobBlock("vorprobe-node26", ERKENNUNG);
  assert.ok(block, "Job vorprobe-node26 soll im Wochenlauf node-erkennung.yml stehen");
  assert.match(block, /node-version: "26"/);
  assert.match(block, /npm test -- /);
  assert.match(block, /matrix:\s+teil: \[1, 2, 3, 4, 5, 6\]/);
  assert.match(block, /NR % 6 == teil % 6/);
  assert.match(ERKENNUNG, /(node-version:\s*["']?)26/);
});

test("Der Node-26-Lauf ist keine Pflicht: nicht in needs von ci, continue-on-error auf Job-Ebene", () => {
  assert.equal(jobBlock("vorprobe-node26"), null, "ci.yml soll keinen Job vorprobe-node26 mehr enthalten, kein PR startet die Probe");
  assert.doesNotMatch(CI, /node-version:\s*["']?26/, "ci.yml soll keine node-version 26 mehr nennen");
  assert.equal(sammelNeeds().includes("vorprobe-node26"), false);
  assert.deepEqual(sammelNeeds(), ["pruefungen", "semgrep", "tests", "webtests", "wiederholung", "testschutz", "lastlauf", "widget-browser"], "ci wartet nicht auf Mutanten zählen und Mutation");
});

test("Die Pflicht-Tests bleiben auf Node 22", () => {
  const block = jobBlock("tests");
  assert.doesNotMatch(block, /node-version/);
  assert.doesNotMatch(block, /^ {4}continue-on-error:/m, "Der Job tests soll auf Job-Ebene kein continue-on-error haben, er bleibt Pflicht");
});

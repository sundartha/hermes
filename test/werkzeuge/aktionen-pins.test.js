import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOWS = ".github/workflows";
const AKTIONEN = ".github/actions";
const SETUP_NODE_V7_1_0 = "949feb2413d6458794dcd2491c4babbbce0c15c1";
const DOWNLOAD_ARTIFACT_V8_0_2 = "9000827ccba6bdab643e8b6fd33ac0654aef8333";
const SETUP_NODE_FUNDSTELLEN_MINDESTENS = 10;
const DOWNLOAD_ARTIFACT_FUNDSTELLEN_MINDESTENS = 2;

function workflowDateien() {
  const workflows = readdirSync(resolve(WURZEL, WORKFLOWS))
    .filter((name) => name.endsWith(".yml"))
    .map((name) => `${WORKFLOWS}/${name}`);
  const aktionen = readdirSync(resolve(WURZEL, AKTIONEN), { withFileTypes: true })
    .filter((eintrag) => eintrag.isDirectory())
    .map((eintrag) => `${AKTIONEN}/${eintrag.name}/action.yml`)
    .filter((pfad) => existsSync(resolve(WURZEL, pfad)));
  return [...workflows, ...aktionen];
}

function fundstellen(aktion) {
  const muster = new RegExp(`uses:\\s*actions/${aktion}@(\\S+)`);
  return workflowDateien().flatMap((pfad) =>
    readFileSync(resolve(WURZEL, pfad), "utf8")
      .split("\n")
      .flatMap((zeile, index) => {
        const treffer = zeile.match(muster);
        return treffer ? [{ ort: `${pfad}:${index + 1}`, pin: treffer[1] }] : [];
      }),
  );
}

test("jede setup-node-Fundstelle nennt den Pin von v7.1.0", () => {
  const stellen = fundstellen("setup-node");
  assert.ok(
    stellen.length >= SETUP_NODE_FUNDSTELLEN_MINDESTENS,
    `mindestens ${SETUP_NODE_FUNDSTELLEN_MINDESTENS} setup-node-Fundstellen erwartet, gefunden: ${stellen.length}`,
  );
  for (const { ort, pin } of stellen) {
    assert.equal(pin, SETUP_NODE_V7_1_0, `${ort} soll setup-node v7.1.0 (${SETUP_NODE_V7_1_0}) nennen`);
  }
});

test("jede download-artifact-Fundstelle nennt den Pin von v8.0.2", () => {
  const stellen = fundstellen("download-artifact");
  assert.ok(
    stellen.length >= DOWNLOAD_ARTIFACT_FUNDSTELLEN_MINDESTENS,
    `mindestens ${DOWNLOAD_ARTIFACT_FUNDSTELLEN_MINDESTENS} download-artifact-Fundstellen erwartet, gefunden: ${stellen.length}`,
  );
  for (const { ort, pin } of stellen) {
    assert.equal(
      pin,
      DOWNLOAD_ARTIFACT_V8_0_2,
      `${ort} soll download-artifact v8.0.2 (${DOWNLOAD_ARTIFACT_V8_0_2}) nennen`,
    );
  }
});

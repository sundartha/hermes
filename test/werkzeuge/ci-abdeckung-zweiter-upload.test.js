import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const WORKFLOW = parse(
  readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
);
const JOB = WORKFLOW.jobs.abdeckung;
const UPLOADS = JOB.steps.filter((schritt) =>
  String(schritt.uses).startsWith("actions/upload-artifact@"),
);
const NUR_NACH_FEHLSCHLAG = /^steps\.([\w-]+)\.outcome == 'failure'$/;

function bedingungErfuellt(schritt, ausgaenge, jobRot) {
  if (schritt.if === undefined) return !jobRot;
  const treffer = NUR_NACH_FEHLSCHLAG.exec(schritt.if);
  assert.ok(treffer, `unbekannte Bedingung: ${schritt.if}`);
  return !jobRot && ausgaenge[treffer[1]] === "failure";
}

function hochladen(gelingt) {
  const ausgaenge = {};
  const versuche = [];
  let jobRot = false;
  for (const schritt of UPLOADS) {
    if (!bedingungErfuellt(schritt, ausgaenge, jobRot)) continue;
    const ausgang = gelingt[versuche.length] ? "success" : "failure";
    versuche.push(schritt);
    if (schritt.id !== undefined) ausgaenge[schritt.id] = ausgang;
    jobRot ||= ausgang === "failure" && schritt["continue-on-error"] !== true;
  }
  return { versuche, jobRot };
}

test("Abdeckung: scheitert der erste Upload, folgt genau ein zweiter mit demselben Namen und Pfad und overwrite", () => {
  const { versuche, jobRot } = hochladen([false, true]);

  assert.equal(versuche.length, 2);
  assert.equal(jobRot, false);
  const [erster, zweiter] = versuche;
  assert.equal(zweiter.uses, erster.uses);
  assert.deepEqual(erster.with, { name: "abdeckung-${{ matrix.teil }}", path: "abdeckung" });
  assert.deepEqual(zweiter.with, { ...erster.with, overwrite: true });
});

test("Abdeckung: scheitern beide Uploads, ist der Job rot und es gibt keinen dritten Versuch", () => {
  const { versuche, jobRot } = hochladen([false, false, false]);

  assert.equal(versuche.length, 2);
  assert.equal(jobRot, true);
  assert.equal(JOB["continue-on-error"], undefined);
});

test("Abdeckung: gelingt der erste Upload, läuft kein zweiter", () => {
  const { versuche, jobRot } = hochladen([true]);

  assert.equal(versuche.length, 1);
  assert.equal(jobRot, false);
});

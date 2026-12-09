import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const LABEL = "verhalten-geaendert";

test("TESTSCHUTZ_AUSWEG ist aus tools/testschutz.mjs importierbar und nicht leer", async () => {
  const { TESTSCHUTZ_AUSWEG } = await import("../../tools/testschutz.mjs");
  assert.equal(typeof TESTSCHUTZ_AUSWEG, "string", "tools/testschutz.mjs exportiert TESTSCHUTZ_AUSWEG als Text, auf den die Anleitungen verweisen");
  assert.notEqual(TESTSCHUTZ_AUSWEG.trim(), "", "TESTSCHUTZ_AUSWEG ist nicht leer");
  assert.ok(!TESTSCHUTZ_AUSWEG.includes(LABEL), "TESTSCHUTZ_AUSWEG nennt das Label verhalten-geaendert nicht mehr");
});

test("Die Fehlermeldung von SG-12 nennt das Label verhalten-geaendert nicht", () => {
  const text = readFileSync(new URL("../sicherheit/werkzeugtexte.test.js", import.meta.url), "utf8");
  assert.ok(!text.includes(LABEL), "test/sicherheit/werkzeugtexte.test.js verweist auf TESTSCHUTZ_AUSWEG, nicht auf das Label verhalten-geaendert");
});

test("Der Testschutz startet nicht bei Labels: die CI hat keinen Auslöser labeled oder unlabeled, und es gibt keinen eigenen Workflow testschutz.yml", () => {
  const workflow = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
  const typen = workflow.on.pull_request.types;
  for (const art of ["labeled", "unlabeled"]) assert.ok(!typen.includes(art), `pull_request.types von ci.yml enthält ${art} nicht, kein Label gibt etwas frei`);
  assert.ok(workflow.jobs.testschutz, "Der Testschutz ist ein Job in ci.yml");
  assert.equal(existsSync(new URL("../../.github/workflows/testschutz.yml", import.meta.url)), false, "testschutz.yml gibt es nicht mehr, sonst liefe der Testschutz im PR doppelt");
});

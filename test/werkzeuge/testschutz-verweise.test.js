import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("Der Workflow Testschutz startet bei geändertem PR-Text neu und nicht mehr bei Labels", () => {
  const workflow = parse(readFileSync(new URL("../../.github/workflows/testschutz.yml", import.meta.url), "utf8"));
  const typen = workflow.on.pull_request.types;
  assert.ok(typen.includes("edited"), "pull_request.types enthält edited, damit ein nachgetragenes Zitat den Testschutz neu startet");
  assert.ok(!typen.includes("labeled"), "pull_request.types enthält labeled nicht mehr, ein Label gibt nichts frei");
  assert.ok(!typen.includes("unlabeled"), "pull_request.types enthält unlabeled nicht mehr, ein Label gibt nichts frei");
});

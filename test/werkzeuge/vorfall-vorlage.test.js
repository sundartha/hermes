import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const leseVorlage = () =>
  parse(readFileSync(new URL("../../.github/ISSUE_TEMPLATE/vorfall.yml", import.meta.url), "utf8"));

test("Wer einen Vorfall meldet, sieht genau die vier Felder, die das Repo bausystem ausliest, und muss nur die ersten beiden ausfüllen", () => {
  const felder = leseVorlage()
    .body.filter((block) => block.type !== "markdown")
    .map((feld) => ({
      beschriftung: feld.attributes.label,
      pflicht: feld.validations?.required ?? false,
    }));

  assert.deepEqual(felder, [
    { beschriftung: "Was war kaputt", pflicht: true },
    { beschriftung: "Bemerkt um", pflicht: true },
    { beschriftung: "Verursacht durch PR", pflicht: false },
    { beschriftung: "Behoben durch PR", pflicht: false },
  ]);
});

test("Ein mit der Vorlage gemeldeter Vorfall trägt genau das Etikett „vorfall“", () => {
  assert.deepEqual(leseVorlage().labels, ["vorfall"]);
});

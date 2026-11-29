import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });

test("keine-aufnahme: Meldung nennt das Werkzeug und keine Quelldatei mit .js-Endung", async () => {
  const [ergebnis] = await eslint.lintText("export const a = { recordingUrl: 1 };\n", {
    filePath: resolve(WURZEL, "src/probe-aufnahme.js"),
  });
  const texte = ergebnis.messages
    .filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith("keine-aufnahme:"))
    .map((meldung) => meldung.message);
  assert.equal(texte.length, 1);
  assert.match(texte[0], /get_call_result/);
  assert.doesNotMatch(texte[0], /anruf-ergebnis\.js/);
  assert.doesNotMatch(texte[0], /anruf-lesen\.js/);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { quelltexteUnter } from "../helpers.js";

const KUNDENTEXT_LESER = ["src/telephony/call-finish.ts"];
const OHNE_LOCALE_FOR = ["src/telephony/call-finish.ts", "src/mcp/anruf-lesen.ts"];

test("Nachbereitung und MCP-Lesen lesen die Anrufsprache nie selbst aus localeFor(call", () => {
  const quellen = Object.fromEntries(quelltexteUnter("src"));
  const treffer = Object.entries(quellen)
    .filter(([datei, inhalt]) => datei !== "src/i18n/kundentext.ts" && /localeFor\(call/.test(inhalt))
    .map(([datei]) => datei);
  assert.deepEqual(treffer, []);
  for (const datei of KUNDENTEXT_LESER) {
    assert.match(quellen[datei], /kundentext\(/);
  }
  for (const datei of OHNE_LOCALE_FOR) {
    assert.doesNotMatch(quellen[datei], /localeFor/);
  }
});

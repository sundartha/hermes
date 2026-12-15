import assert from "node:assert/strict";
import { test } from "node:test";

import { quelltexteUnter } from "../helpers.js";

const DIREKTLESER = ["src/telephony/call-finish.ts"];
const OHNE_ANRUFSPRACHE = ["src/mcp/anruf-lesen.ts"];

test("Nachbereitung und MCP-Lesen lesen die Anrufsprache nie selbst aus localeFor(call", () => {
  const quellen = Object.fromEntries(quelltexteUnter("src"));
  const treffer = Object.entries(quellen)
    .filter(([datei, inhalt]) => datei !== "src/i18n/kundentext.ts" && /localeFor\(call/.test(inhalt))
    .map(([datei]) => datei);
  assert.deepEqual(treffer, []);
  for (const datei of DIREKTLESER) {
    assert.match(quellen[datei], /kundentext\(/);
    assert.doesNotMatch(quellen[datei], /localeFor/);
  }
  for (const datei of OHNE_ANRUFSPRACHE) assert.doesNotMatch(quellen[datei], /localeFor/);
});

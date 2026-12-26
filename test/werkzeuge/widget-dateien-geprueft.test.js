import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { checkTokens } from "../../scripts/check-token-sync.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";

const GERUEST = "src/ui/widgets/call/geruest.html";
const AUSSEHEN = "src/ui/widgets/call/aussehen.css";
const ENTWURF = "design-system/mcp/call.html";
const KARTE = "<!-- @dsCard -->\n<main></main>\n";
const IN_ORDNUNG = { [GERUEST]: KARTE, [AUSSEHEN]: "main { color: red; }\n", [ENTWURF]: KARTE };

function befunde(dateien) {
  const rootDir = neuerTempOrdner();
  for (const [name, inhalt] of Object.entries(dateien)) {
    const ziel = join(rootDir, name);
    mkdirSync(dirname(ziel), { recursive: true });
    writeFileSync(ziel, inhalt);
  }
  return checkTokens({ rootDir }).problems;
}

test("check:tokens läuft ohne die gelöschten Stilvariablen der alten Website durch", () => {
  assert.deepEqual(befunde(IN_ORDNUNG), []);
});

test("check:tokens ist mit den Dateien im Repo grün", () => {
  assert.deepEqual(checkTokens().problems, []);
});

for (const { name, datei, inhalt } of [
  { name: "ein Widget-Gerüst mit @import, das der Rahmen im Chat nicht lädt", datei: GERUEST, inhalt: `${KARTE}<style>@import "x.css";</style>` },
  { name: "ein Widget-Stil mit @import, den der Rahmen im Chat nicht lädt", datei: AUSSEHEN, inhalt: '@import "x.css";' },
  { name: "ein Widget-Gerüst ohne @dsCard in der ersten Zeile", datei: GERUEST, inhalt: "<main></main>" },
  { name: "ein Entwurf im Designsystem ohne @dsCard in der ersten Zeile", datei: ENTWURF, inhalt: "<main></main>" },
]) {
  test(`check:tokens meldet genau ${name}`, () => {
    const gefunden = befunde({ ...IN_ORDNUNG, [datei]: inhalt });
    assert.equal(gefunden.length, 1, gefunden.join("\n"));
    assert.ok(gefunden[0].includes(datei), gefunden[0]);
  });
}

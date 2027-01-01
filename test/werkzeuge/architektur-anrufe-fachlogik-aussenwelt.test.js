import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { verstoesseAus } from "../../tools/pruefen.mjs";
import { schreibeFixtureKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const REGEL = "anrufe-fachlogik-ohne-aussenwelt";
const FACHLOGIK = "src/telephony/call-dedup.js";
const KEINE_FACHLOGIK = "src/telephony/ausserhalb-der-liste.js";
const FACHLOGIK_ELEVENLABS = "src/elevenlabs/medienweg.js";
const GROSSE_AUSGABE = 268_435_456;
const wurzel = mkdtempSync(join(tmpdir(), "anrufe-fachlogik-"));

after(() => {
  rmSync(wurzel, { recursive: true, force: true });
});

const VERBOTEN = [
  "src/anrufdaten/eingang.ts",
  "src/store/eingang.js",
  "src/store/eingang.ts",
  "src/store/state-ops.js",
  "src/db/pool.js",
  "src/utils/anfrage.ts",
  "src/utils/uhr-warten.ts",
  "src/telephony/adapters/telnyx.js",
];
const REINE_HILFE = "src/utils/timer.ts";
const IMPORTE = {
  [FACHLOGIK]: [...VERBOTEN, REINE_HILFE],
  [FACHLOGIK_ELEVENLABS]: ["src/store/eingang.js"],
  [KEINE_FACHLOGIK]: VERBOTEN,
};

function relativ(von, ziel) {
  const teile = dirname(von).split("/").length;
  return `${"../".repeat(teile - 1)}${ziel.replace(/^src\//, "")}`;
}

let gemeldet;

before(() => {
  mkdirSync(join(wurzel, "tools"));
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(wurzel, ".dependency-cruiser.cjs"));
  schreibeFixtureKarte(wurzel);
  symlinkSync(join(WURZEL, "node_modules"), join(wurzel, "node_modules"));
  const quellen = Object.entries(IMPORTE).map(([von, ziele]) => [von, ziele.map((ziel) => `import "${relativ(von, ziel)}";\n`).join("")]);
  const ziele = [...VERBOTEN, REINE_HILFE].map((ziel) => [ziel, "export const x = 1;\n"]);
  for (const [pfad, inhalt] of [...quellen, ...ziele]) {
    mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
    writeFileSync(join(wurzel, pfad), inhalt);
  }
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: wurzel, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  gemeldet = verstoesseAus(JSON.parse(lauf.stdout)).filter((eintrag) => eintrag.startsWith(`${REGEL}: `));
});

const gemeldeteZiele = (von) => gemeldet.filter((eintrag) => eintrag.startsWith(`${REGEL}: ${von} → `)).map((eintrag) => eintrag.split(" → ")[1]).sort();

test("Fachlogik des Anrufbereichs darf Speicher, Anrufdaten, Datenbank, Netz, Warten auf die Uhr und Anbieter-Adapter nicht importieren, reine Hilfen wie src/utils/timer.ts schon", () => {
  assert.deepEqual(gemeldeteZiele(FACHLOGIK), [...VERBOTEN].sort());
});

test("Fachlogik des Anrufbereichs in src/elevenlabs/ wird ebenfalls geprüft", () => {
  assert.deepEqual(gemeldeteZiele(FACHLOGIK_ELEVENLABS), ["src/store/eingang.js"]);
});

test("Eine Datei außerhalb der Fachlogik-Liste darf Speicher, Anrufdaten, Datenbank, Netz und Anbieter-Adapter importieren", () => {
  assert.deepEqual(gemeldeteZiele(KEINE_FACHLOGIK), []);
});

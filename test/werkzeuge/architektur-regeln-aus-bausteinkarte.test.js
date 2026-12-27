import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { verstoesseAus } from "../../tools/pruefen.mjs";
import { schreibeFixtureKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const TESTREGEL = "tests-nur-ueber-eingaenge";
const FACHLOGIKREGEL = "anrufe-fachlogik-ohne-aussenwelt";
const GROSSE_AUSGABE = 268_435_456;
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

function verstoesse(regel, von, ziel) {
  const wurzel = mkdtempSync(join(tmpdir(), "architektur-bausteinkarte-"));
  ordner.push(wurzel);
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(wurzel, ".dependency-cruiser.cjs"));
  schreibeFixtureKarte(wurzel);
  symlinkSync(join(WURZEL, "node_modules"), join(wurzel, "node_modules"));
  const weg = posix.relative(dirname(von), ziel);
  for (const [pfad, inhalt] of [[von, `import "${weg.startsWith(".") ? weg : `./${weg}`}";\n`], [ziel, "export const x = 1;\n"]]) {
    mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
    writeFileSync(join(wurzel, pfad), inhalt);
  }
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), [...["src", "test"].filter((teil) => existsSync(join(wurzel, teil))), "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: wurzel, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  return verstoesseAus(JSON.parse(lauf.stdout)).filter((eintrag) => eintrag.startsWith(`${regel}: `));
}

const TEST = "test/probe/zugang.test.js";

test("Test importiert den Test-Zugang src/telephony/call-finish.ts aus der Bausteinkarte: kein Verstoß", () => {
  assert.deepEqual(verstoesse(TESTREGEL, TEST, "src/telephony/call-finish.ts"), [], "call-finish ist Test-Zugang laut tools/bausteine.json");
});

test("Test importiert die Fachlogik src/consult/question.ts aus der Bausteinkarte: kein Verstoß", () => {
  assert.deepEqual(verstoesse(TESTREGEL, TEST, "src/consult/question.ts"), [], "question.ts ist Fachlogik von rueckfrage laut tools/bausteine.json");
});

test("Test importiert src/billing/activation.ts, Baustein-Eingang ohne Test-Zugang: genau ein Verstoß", () => {
  assert.deepEqual(verstoesse(TESTREGEL, TEST, "src/billing/activation.ts"), [`${TESTREGEL}: ${TEST} → src/billing/activation.ts`]);
});

test("Fachlogik src/telephony/anruf-fristen.ts aus der Bausteinkarte importiert src/store/eingang.js: ein Verstoß", () => {
  const von = "src/telephony/anruf-fristen.ts";
  assert.deepEqual(verstoesse(FACHLOGIKREGEL, von, "src/store/eingang.js"), [`${FACHLOGIKREGEL}: ${von} → src/store/eingang.js`], "anruf-fristen ist Fachlogik von anrufe laut tools/bausteine.json");
});

test("src/telephony/call-finish.ts ist keine Fachlogik und darf src/store/eingang.js importieren", () => {
  assert.deepEqual(verstoesse(FACHLOGIKREGEL, "src/telephony/call-finish.ts", "src/store/eingang.js"), [], "nur die Fachlogik des Bausteins anrufe fällt unter die Regel");
});

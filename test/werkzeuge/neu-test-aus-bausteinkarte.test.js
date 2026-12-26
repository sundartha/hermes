import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { schreibeFixtureKarte } from "../helpers/bausteinkarte.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const NEU = join(WURZEL, "tools/neu.mjs");
const QUELLEN = ["src/routes/api-inbox.ts", "src/consult/question.ts", "src/betrieb/lage.ts", "src/billing/activation.ts", "src/worker/provisioning.ts"];
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

function neu(ziel, name) {
  const root = mkdtempSync(join(tmpdir(), "neu-bausteinkarte-"));
  ordner.push(root);
  schreibeFixtureKarte(root);
  for (const quelle of QUELLEN) {
    mkdirSync(dirname(join(root, quelle)), { recursive: true });
    writeFileSync(join(root, quelle), "export const x = 1;\n");
  }
  const ergebnis = spawnSync(process.execPath, [NEU, "--wurzel", root, "test", ziel, name], { cwd: root, encoding: "utf8" });
  return { root, ergebnis };
}

test("neu test posteingang probe legt test/posteingang/probe.test.js über den Test-Zugang src/routes/api-inbox.ts an", () => {
  const { root, ergebnis } = neu("posteingang", "probe");
  assert.equal(ergebnis.status, 0, `npm run neu liest die Karte nur aus tools/bausteine.json: ${ergebnis.stderr}`);
  assert.match(readFileSync(join(root, "test/posteingang/probe.test.js"), "utf8"), /from "\.\.\/\.\.\/src\/routes\/api-inbox\.ts"/);
});

test("neu test rueckfrage probe importiert die Fachlogik src/consult/question.ts der Karte", () => {
  const { root, ergebnis } = neu("rueckfrage", "probe");
  assert.equal(ergebnis.status, 0, `die Fachlogik des Bausteins rueckfrage steht in tools/bausteine.json: ${ergebnis.stderr}`);
  assert.match(readFileSync(join(root, "test/rueckfrage/probe.test.js"), "utf8"), /from "\.\.\/\.\.\/src\/consult\/question\.ts"/);
});

for (const baustein of ["abrechnung", "nummern"]) {
  test(`neu test ${baustein} probe: Baustein ohne Test-Zugang bricht mit Exit 1 und Verweis auf tools/bausteine.json ab`, () => {
    const { root, ergebnis } = neu(baustein, "probe");
    assert.equal(ergebnis.status, 1);
    assert.match(ergebnis.stderr, /tools\/bausteine\.json/, "die Meldung nennt die einzige Karte tools/bausteine.json");
    assert.equal(existsSync(join(root, `test/${baustein}/probe.test.js`)), false);
  });
}

for (const ordnerName of ["anrufpause", "ausfallproben", "betrieb", "einstellungen", "gemeinsam", "last", "mandant", "sicherheit", "start", "utils", "werkzeuge"]) {
  test(`neu test ${ordnerName} probe legt eine Datei mit der Querschnittsvorlage an`, () => {
    const { root, ergebnis } = neu(ordnerName, "probe");
    assert.equal(ergebnis.status, 0, `${ordnerName} bekommt die Querschnittsvorlage: ${ergebnis.stderr}`);
    const text = readFileSync(join(root, `test/${ordnerName}/probe.test.js`), "utf8");
    assert.doesNotMatch(text, /src\//);
    assert.match(text, /test\("probe: /);
  });
}

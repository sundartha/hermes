import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const SUPPRESSIONS = "eslint-suppressions.json";
const FEST = "tools/basis/fester-importpfad.json";
const REGEL = "a-nicht-nach-b";
const CRUISER = ".dependency-cruiser.cjs";

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function json(wert) {
  return `${JSON.stringify(wert, null, 2)}\n`;
}

function lauf(schritt, vorher, { nachher, entfernt = [] }) {
  const ordner = mkdtempSync(join(tmpdir(), "umzug-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, { ".gitignore": "node_modules\n", ...vorher });
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    for (const pfad of entfernt) rmSync(join(ordner, pfad));
    schreibe(ordner, nachher);
    const ergebnis = spawnSync("node", [PRUEFEN, schritt, "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    return { gruen: ergebnis.status === 0, text: ergebnis.stdout };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function suppressions(...eintraege) {
  return json(Object.fromEntries(eintraege.map(([datei, regel, anzahl]) => [datei, { [regel]: { count: anzahl } }])));
}

function bestaende(vorher, nachher) {
  return lauf("bestaende", vorher, { nachher });
}

test("SG-21 Bestände: genau ein Eintrag zieht von .js nach .ts um, kein gewachsener Eintrag", () => {
  const ergebnis = bestaende(
    { [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 3]) },
    { [SUPPRESSIONS]: suppressions(["src/a.ts", "no-undef", 3]) },
  );
  assert.match(ergebnis.text, /kein Eintrag neu oder gewachsen/);
  assert.equal(ergebnis.gruen, true);
});

test("SG-21 Bestände: Umzug in einer Liste mit Zähler pro Schlüssel", () => {
  const alt = { [FEST]: json({ befunde: ["src/a.js|h1", "src/a.js|h1", "src/c.js|h2"] }) };
  const beide = bestaende(alt, { [FEST]: json({ befunde: ["src/a.ts|h1", "src/a.ts|h1", "src/c.js|h2"] }) });
  assert.equal(beide.gruen, true);
  const zuviele = bestaende(alt, { [FEST]: json({ befunde: ["src/a.ts|h1", "src/a.ts|h1", "src/a.ts|h1", "src/c.js|h2"] }) });
  assert.equal(zuviele.gruen, false);
  assert.match(zuviele.text, /neu oder öfter eingefroren: befunde\|src\/a\.ts\|h1/);
});

test("SG-21 Bestände: Listeneintrag, der nur teilweise nach .ts umzieht, bleibt rot", () => {
  const alt = { [FEST]: json({ befunde: ["src/a.js|h1", "src/a.js|h1"] }) };
  const ergebnis = bestaende(alt, { [FEST]: json({ befunde: ["src/a.js|h1", "src/a.ts|h1"] }) });
  assert.equal(ergebnis.gruen, false);
  assert.match(ergebnis.text, /neu oder öfter eingefroren: befunde\|src\/a\.ts\|h1/);
});

test("SG-21 Bestände: Zähler sinkt beim Umzug von .js nach .ts bleibt grün", () => {
  const ergebnis = bestaende({ [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 3]) }, { [SUPPRESSIONS]: suppressions(["src/a.ts", "no-undef", 2]) });
  assert.equal(ergebnis.gruen, true);
});

const BESTAND_ROT = [
  [
    "alter Eintrag bleibt zusätzlich",
    suppressions(["src/a.js", "no-undef", 3]),
    json({ "src/a.js": { "no-undef": { count: 3 } }, "src/a.ts": { "no-undef": { count: 3 } } }),
  ],
  [
    "alter Eintrag schrumpft nur und bleibt zusätzlich",
    suppressions(["src/a.js", "no-undef", 3]),
    json({ "src/a.js": { "no-undef": { count: 1 } }, "src/a.ts": { "no-undef": { count: 2 } } }),
  ],
  [
    "zwei neue Einträge für einen verschwundenen",
    suppressions(["src/a.js", "no-undef", 3]),
    json({ "src/a.ts": { "no-undef": { count: 3 }, "id-length": { count: 3 } } }),
  ],
  [
    "Eintrag einer anderen Datei verschwindet",
    json({ "src/a.js": { "no-undef": { count: 3 } }, "src/b.js": { "no-undef": { count: 3 } } }),
    suppressions(["src/a.js", "no-undef", 3], ["src/c.ts", "no-undef", 3]),
  ],
  ["Zähler wächst beim Umzug", suppressions(["src/a.js", "no-undef", 3]), suppressions(["src/a.ts", "no-undef", 4])],
  ["Regelname ändert sich beim Umzug", suppressions(["src/a.js", "no-undef", 3]), suppressions(["src/a.ts", "id-length", 3])],
  ["anderer Pfad beim Umzug", suppressions(["src/a.js", "no-undef", 3]), suppressions(["src/b.ts", "no-undef", 3])],
  ["ts zu js", suppressions(["src/a.ts", "no-undef", 3]), suppressions(["src/a.js", "no-undef", 3])],
  ["mjs zu ts", suppressions(["src/a.mjs", "no-undef", 3]), suppressions(["src/a.ts", "no-undef", 3])],
  ["cjs zu ts", suppressions(["src/a.cjs", "no-undef", 3]), suppressions(["src/a.ts", "no-undef", 3])],
  ["Eintrag ohne Vorgänger", json({}), suppressions(["src/a.ts", "no-undef", 3])],
  ["Testdatei zieht in einen Bereichsordner, Zähler wächst", suppressions(["test/x.test.js", "no-undef", 3]), suppressions(["test/sicherheit/x.test.js", "no-undef", 4])],
  ["Testdatei zieht in einen Bereichsordner und heißt anders", suppressions(["test/x.test.js", "no-undef", 2]), suppressions(["test/sicherheit/y.test.js", "no-undef", 2])],
  ["Testdatei zieht aus einem anderen Unterordner um", suppressions(["test/alt/x.test.js", "no-undef", 2]), suppressions(["test/sicherheit/x.test.js", "no-undef", 2])],
  ["Testdatei zieht aus src nach test", suppressions(["src/x.test.js", "no-undef", 2]), suppressions(["test/sicherheit/x.test.js", "no-undef", 2])],
  ["Testdatei zieht zwei Ordner tief", suppressions(["test/x.test.js", "no-undef", 2]), suppressions(["test/sicherheit/tief/x.test.js", "no-undef", 2])],
  ["Testdatei zieht aus test in einen anderen Ordner", suppressions(["test/x.test.js", "no-undef", 2]), suppressions(["tools/sicherheit/x.test.js", "no-undef", 2])],
  ["Testdatei zieht aus dem Bereichsordner zurück nach test", suppressions(["test/sicherheit/x.test.js", "no-undef", 2]), suppressions(["test/x.test.js", "no-undef", 2])],
  ["Testdatei im Bereichsordner ohne Vorgänger", json({}), suppressions(["test/sicherheit/x.test.js", "no-undef", 2])],
  [
    "Testdatei im Bereichsordner, alter Eintrag bleibt zusätzlich",
    suppressions(["test/x.test.js", "no-undef", 2]),
    suppressions(["test/x.test.js", "no-undef", 2], ["test/sicherheit/x.test.js", "no-undef", 2]),
  ],
  ["Datei zieht aus der Wurzel von src in einen Ordner, Zähler wächst", suppressions(["src/a.ts", "no-undef", 3]), suppressions(["src/utils/a.ts", "no-undef", 4])],
  [
    "Datei zieht aus der Wurzel von src in einen Ordner, alter Eintrag bleibt zusätzlich",
    suppressions(["src/a.ts", "no-undef", 3]),
    suppressions(["src/a.ts", "no-undef", 3], ["src/utils/a.ts", "no-undef", 3]),
  ],
  [
    "Datei zieht aus der Wurzel von src in einen Ordner, alter Eintrag schrumpft nur",
    suppressions(["src/a.ts", "no-undef", 3]),
    suppressions(["src/a.ts", "no-undef", 1], ["src/utils/a.ts", "no-undef", 2]),
  ],
  ["Datei zieht aus der Wurzel von src in einen Ordner, Regelname ändert sich", suppressions(["src/a.ts", "no-undef", 3]), suppressions(["src/utils/a.ts", "id-length", 3])],
  ["Datei zieht aus der Wurzel von src in einen Ordner und heißt anders", suppressions(["src/a.ts", "no-undef", 3]), suppressions(["src/utils/b.ts", "no-undef", 3])],
  ["Datei zieht aus der Wurzel von src zwei Ordner tief", suppressions(["src/a.ts", "no-undef", 3]), suppressions(["src/utils/tief/a.ts", "no-undef", 3])],
  ["Datei zieht von einem Ordner in src in einen anderen", suppressions(["src/alt/a.ts", "no-undef", 3]), suppressions(["src/utils/a.ts", "no-undef", 3])],
  ["Datei zieht aus einem Ordner zurück in die Wurzel von src", suppressions(["src/utils/a.ts", "no-undef", 3]), suppressions(["src/a.ts", "no-undef", 3])],
  ["Datei zieht im src-Ordner der Website um", suppressions(["apps/web/src/a.js", "no-undef", 3]), suppressions(["apps/web/src/lib/a.js", "no-undef", 3])],
];

for (const [name, vorher, nachher] of BESTAND_ROT) {
  test(`SG-21 Bestände: ${name} bleibt rot`, () => {
    const ergebnis = bestaende({ [SUPPRESSIONS]: vorher }, { [SUPPRESSIONS]: nachher });
    assert.equal(ergebnis.gruen, false);
    assert.match(ergebnis.text, /neu oder öfter eingefroren/);
  });
}

const AUS_DER_WURZEL = [
  ["src/a.ts", "src/utils/a.ts"],
  ["src/zwei-worte.js", "src/ziel-ordner/zwei-worte.js"],
];

for (const [alt, neu] of AUS_DER_WURZEL) {
  test(`SG-21 Bestände: Ausnahme zieht mit ihrer Datei von ${alt} nach ${neu} um, kein gewachsener Eintrag`, () => {
    const ergebnis = bestaende({ [SUPPRESSIONS]: suppressions([alt, "no-undef", 3]) }, { [SUPPRESSIONS]: suppressions([neu, "no-undef", 3]) });
    assert.match(ergebnis.text, /kein Eintrag neu oder gewachsen/);
    assert.equal(ergebnis.gruen, true);
  });
}

test("SG-21 Bestände: Ein Eintrag aus der Wurzel von src deckt nur einen neuen Ort, der zweite bleibt rot", () => {
  const ergebnis = bestaende(
    { [SUPPRESSIONS]: suppressions(["src/a.ts", "no-undef", 3]) },
    { [SUPPRESSIONS]: suppressions(["src/utils/a.ts", "no-undef", 3], ["src/zweiter/a.ts", "no-undef", 3]) },
  );
  assert.equal(ergebnis.gruen, false);
  const gemeldet = ergebnis.text.split("\n").filter((zeile) => zeile.includes("neu oder öfter eingefroren"));
  assert.deepEqual(gemeldet, [`${SUPPRESSIONS}: neu oder öfter eingefroren: src/zweiter/a.ts|no-undef|count`]);
});

test("SG-21 Bestände: Wachstum ohne Umzug und Schrumpfen verhalten sich wie bisher", () => {
  const wachsen = bestaende({ [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 3]) }, { [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 4]) });
  assert.equal(wachsen.gruen, false);
  const schrumpfen = bestaende({ [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 3]) }, { [SUPPRESSIONS]: suppressions(["src/a.js", "no-undef", 2]) });
  assert.equal(schrumpfen.gruen, true);
});

function grundlage(regel = REGEL, von = "^src/a\\\\.[jt]s$") {
  return {
    [CRUISER]: `module.exports={forbidden:[{name:"${regel}",severity:"error",from:{path:"${von}"},to:{path:"^src/[bc]\\\\.[jt]s$"}}]};\n`,
    "test/leer.js": "\n",
    "src/b.js": "export const b = 1;\n",
  };
}

const IMPORT_B = 'import { b } from "./b.js"; export const a = b;\n';

function architektur(vorher, nachher, entfernt = []) {
  return lauf("architektur", vorher, { nachher, entfernt });
}

test("SG-21 Architektur: Verstoß zieht mit seiner Datei von .js nach .ts um, kein neuer Verstoß", () => {
  const ergebnis = architektur({ ...grundlage(), "src/a.js": IMPORT_B }, { "src/a.ts": IMPORT_B }, ["src/a.js"]);
  assert.doesNotMatch(ergebnis.text, /Neuer Architekturverstoß/);
  assert.match(ergebnis.text, /Architektur: 0 neue Verstöße/);
  assert.equal(ergebnis.gruen, true);
});

test("SG-21 Architektur: beide Enden des Verstoßes ziehen um", () => {
  const ergebnis = architektur(
    { ...grundlage(), "src/a.js": IMPORT_B },
    { "src/a.ts": 'import { b } from "./b.ts"; export const a = b;\n', "src/b.ts": "export const b = 1;\n" },
    ["src/a.js", "src/b.js"],
  );
  assert.match(ergebnis.text, /Architektur: 0 neue Verstöße/);
});

test("SG-21 Architektur: Verstoß bleibt neu, wenn der Basis-Verstoß bestehen bleibt", () => {
  const ergebnis = architektur({ ...grundlage(), "src/a.js": IMPORT_B }, { "src/a.ts": IMPORT_B });
  assert.match(ergebnis.text, new RegExp(`Neuer Architekturverstoß: ${REGEL}: src/a\\.ts → src/b\\.js`));
  assert.equal(ergebnis.gruen, false);
});

test("SG-21 Architektur: Verstoß einer anderen Datei bleibt neu", () => {
  const vorher = { ...grundlage(REGEL, "^src/[ac]\\\\.[jt]s$"), "src/a.js": IMPORT_B };
  const ergebnis = architektur(vorher, { "src/c.ts": IMPORT_B }, ["src/a.js"]);
  assert.match(ergebnis.text, new RegExp(`Neuer Architekturverstoß: ${REGEL}: src/c\\.ts → src/b\\.js`));
  assert.equal(ergebnis.gruen, false);
});

test("SG-21 Architektur: Verstoß einer anderen Regel bleibt neu", () => {
  const ergebnis = architektur({ ...grundlage(), "src/a.js": IMPORT_B }, { ...grundlage("andere-regel"), "src/a.ts": IMPORT_B }, ["src/a.js"]);
  assert.match(ergebnis.text, /Neuer Architekturverstoß: andere-regel: src\/a\.ts → src\/b\.js/);
  assert.equal(ergebnis.gruen, false);
});

test("SG-21 Architektur: ts zu js und mjs zu ts bleiben neu", () => {
  const tsAlt = { ...grundlage(), "src/a.ts": IMPORT_B };
  const zuJs = architektur(tsAlt, { "src/a.js": IMPORT_B }, ["src/a.ts"]);
  assert.match(zuJs.text, /Neuer Architekturverstoß: a-nicht-nach-b: src\/a\.js → src\/b\.js/);
  const mjs = architektur({ ...grundlage(), "src/a.mjs": IMPORT_B }, { "src/a.ts": IMPORT_B }, ["src/a.mjs"]);
  assert.equal(mjs.gruen, false);
  assert.match(mjs.text, /Neuer Architekturverstoß/);
});

test("SG-21 Architektur: neuer Verstoß ohne Vorgänger bleibt rot, Basis ohne Verstoß bleibt grün", () => {
  const sauber = { ...grundlage(), "src/a.js": "export const a = 1;\n" };
  assert.equal(architektur(sauber, { "src/a.ts": "export const a = 1;\n" }, ["src/a.js"]).gruen, true);
  const neu = architektur(sauber, { "src/a.js": IMPORT_B });
  assert.equal(neu.gruen, false);
  assert.match(neu.text, /Neuer Architekturverstoß: a-nicht-nach-b: src\/a\.js → src\/b\.js/);
});

const TEST_ALT = "test/x.test.js";
const TEST_NEU = "test/sicherheit/x.test.js";
const IMPORT_B_FLACH = 'import { b } from "../src/b.js"; export const a = b;\n';
const IMPORT_B_BEREICH = 'import { b } from "../../src/b.js"; export const a = b;\n';
const IMPORT_B_UND_C_BEREICH = 'import { b } from "../../src/b.js"; import { c } from "../../src/c.js"; export const a = [b, c];\n';

const ARCHITEKTUR_ROT = [
  ["bringt einen zweiten Verstoß mit", { alt: TEST_ALT, neu: TEST_NEU, inhalt: IMPORT_B_UND_C_BEREICH, ziel: "src/c.js" }],
  ["lässt den alten Verstoß zurück", { alt: TEST_ALT, neu: TEST_NEU, entfernt: [] }],
  ["heißt danach anders", { alt: TEST_ALT, neu: "test/sicherheit/y.test.js" }],
  ["kommt aus einem anderen Unterordner", { alt: "test/alt/x.test.js", neu: TEST_NEU, altInhalt: IMPORT_B_BEREICH }],
];

for (const [name, { alt, neu, altInhalt = IMPORT_B_FLACH, inhalt = IMPORT_B_BEREICH, entfernt = [alt], ziel = "src/b.js" }] of ARCHITEKTUR_ROT) {
  test(`SG-21 Architektur: Testdatei zieht in einen Bereichsordner und ${name}, der Verstoß ist neu`, () => {
    const vorher = { ...grundlage(REGEL, "^test/"), "src/c.js": "export const c = 1;\n", [alt]: altInhalt };
    const ergebnis = architektur(vorher, { [neu]: inhalt }, entfernt);
    assert.ok(ergebnis.text.includes(`Neuer Architekturverstoß: ${REGEL}: ${neu} → ${ziel}`), ergebnis.text);
    assert.equal(ergebnis.gruen, false);
  });
}

const WURZEL_ALT = { ...grundlage(REGEL, "^src/(utils/)?a\\\\.ts$"), "src/a.ts": IMPORT_B };
const WURZEL_NEU = { "src/utils/a.ts": 'import { b } from "../b.js"; export const a = b;\n' };

test("SG-21 Architektur: Verstoß zieht mit seiner Datei aus der Wurzel von src in einen Ordner um, kein neuer Verstoß", () => {
  const ergebnis = architektur(WURZEL_ALT, WURZEL_NEU, ["src/a.ts"]);
  assert.match(ergebnis.text, /Architektur: 0 neue Verstöße .*\(1 auf der Basis\)/);
  assert.equal(ergebnis.gruen, true);
});

test("SG-21 Architektur: Datei aus der Wurzel von src steht zusätzlich in einem Ordner, der Verstoß ist neu", () => {
  const ergebnis = architektur(WURZEL_ALT, WURZEL_NEU);
  assert.ok(ergebnis.text.includes(`Neuer Architekturverstoß: ${REGEL}: src/utils/a.ts → src/b.js`), ergebnis.text);
  assert.equal(ergebnis.gruen, false);
});

test("SG-21 Bestände: Ziel-Schlüssel steht schon in der Basis, Suppressions bleiben rot", () => {
  const ergebnis = bestaende(
    { [SUPPRESSIONS]: json({ "src/a.js": { "no-undef": { count: 2 } }, "src/a.ts": { "no-undef": { count: 3 } } }) },
    { [SUPPRESSIONS]: suppressions(["src/a.ts", "no-undef", 5]) },
  );
  assert.equal(ergebnis.gruen, false);
  assert.match(ergebnis.text, /neu oder öfter eingefroren/);
});

test("SG-21 Bestände: Ziel-Schlüssel steht schon in der Basis, Liste bleibt rot", () => {
  const ergebnis = bestaende(
    { [FEST]: json({ befunde: ["src/a.js|h1", "src/a.ts|h1"] }) },
    { [FEST]: json({ befunde: ["src/a.ts|h1", "src/a.ts|h1"] }) },
  );
  assert.equal(ergebnis.gruen, false);
  assert.match(ergebnis.text, /neu oder öfter eingefroren: befunde\|src\/a\.ts\|h1/);
});

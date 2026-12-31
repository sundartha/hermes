import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { bestandAuf, gewachseneEintraege, neueVerstoesse } from "../../tools/pruefen.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const SUPPRESSIONS = "eslint-suppressions.json";

function json(wert) {
  return `${JSON.stringify(wert, null, 2)}\n`;
}

function ausnahmen(...eintraege) {
  const inhalt = {};
  for (const [datei, regel, anzahl] of eintraege) inhalt[datei] = { ...inhalt[datei], [regel]: { count: anzahl } };
  return inhalt;
}

function bestand(ordner, name, inhalt) {
  const datei = join(ordner, name);
  writeFileSync(datei, json(inhalt));
  return bestandAuf(null, { datei });
}

function gewachsen(vorher, jetzt) {
  const ordner = mkdtempSync(join(tmpdir(), "bestand-"));
  try {
    return gewachseneEintraege(bestand(ordner, "vorher.json", vorher), bestand(ordner, "jetzt.json", jetzt));
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const A3 = ausnahmen(["src/a.js", "no-undef", 3]);
const A3_TS = ausnahmen(["src/a.ts", "no-undef", 3]);
const TEST2 = ausnahmen(["test/x.test.js", "no-undef", 2]);
const TEST2_BEREICH = ausnahmen(["test/sicherheit/x.test.js", "no-undef", 2]);

const BESTAENDE = [
  ["Eintrag zieht von .js nach .ts um", A3, A3_TS, []],
  ["Zähler sinkt beim Umzug von .js nach .ts", A3, ausnahmen(["src/a.ts", "no-undef", 2]), []],
  ["Zähler sinkt ohne Umzug", A3, ausnahmen(["src/a.js", "no-undef", 2]), []],
  ["Zähler wächst ohne Umzug", A3, ausnahmen(["src/a.js", "no-undef", 4]), ["src/a.js|no-undef|count"]],
  ["alter Eintrag bleibt zusätzlich", A3, ausnahmen(["src/a.js", "no-undef", 3], ["src/a.ts", "no-undef", 3]), ["src/a.ts|no-undef|count"]],
  ["alter Eintrag schrumpft nur und bleibt zusätzlich", A3, ausnahmen(["src/a.js", "no-undef", 1], ["src/a.ts", "no-undef", 2]), ["src/a.ts|no-undef|count"]],
  ["zwei neue Einträge für einen verschwundenen", A3, ausnahmen(["src/a.ts", "no-undef", 3], ["src/a.ts", "id-length", 3]), ["src/a.ts|id-length|count"]],
  ["Eintrag einer anderen Datei verschwindet", ausnahmen(["src/a.js", "no-undef", 3], ["src/b.js", "no-undef", 3]), ausnahmen(["src/a.js", "no-undef", 3], ["src/c.ts", "no-undef", 3]), ["src/c.ts|no-undef|count"]],
  ["Zähler wächst beim Umzug", A3, ausnahmen(["src/a.ts", "no-undef", 4]), ["src/a.ts|no-undef|count"]],
  ["Regelname ändert sich beim Umzug", A3, ausnahmen(["src/a.ts", "id-length", 3]), ["src/a.ts|id-length|count"]],
  ["anderer Pfad beim Umzug", A3, ausnahmen(["src/b.ts", "no-undef", 3]), ["src/b.ts|no-undef|count"]],
  ["ts zu js", A3_TS, A3, ["src/a.js|no-undef|count"]],
  ["mjs zu ts", ausnahmen(["src/a.mjs", "no-undef", 3]), A3_TS, ["src/a.ts|no-undef|count"]],
  ["cjs zu ts", ausnahmen(["src/a.cjs", "no-undef", 3]), A3_TS, ["src/a.ts|no-undef|count"]],
  ["Eintrag ohne Vorgänger", {}, A3_TS, ["src/a.ts|no-undef|count"]],
  ["Ziel steht schon in der Basis", ausnahmen(["src/a.js", "no-undef", 2], ["src/a.ts", "no-undef", 3]), ausnahmen(["src/a.ts", "no-undef", 5]), ["src/a.ts|no-undef|count"]],
  ["Testdatei zieht in einen Bereichsordner, Zähler wächst", ausnahmen(["test/x.test.js", "no-undef", 3]), ausnahmen(["test/sicherheit/x.test.js", "no-undef", 4]), ["test/sicherheit/x.test.js|no-undef|count"]],
  ["Testdatei zieht in einen Bereichsordner und heißt anders", TEST2, ausnahmen(["test/sicherheit/y.test.js", "no-undef", 2]), ["test/sicherheit/y.test.js|no-undef|count"]],
  ["Testdatei zieht aus einem anderen Unterordner um", ausnahmen(["test/alt/x.test.js", "no-undef", 2]), TEST2_BEREICH, ["test/sicherheit/x.test.js|no-undef|count"]],
  ["Testdatei zieht aus src nach test", ausnahmen(["src/x.test.js", "no-undef", 2]), TEST2_BEREICH, ["test/sicherheit/x.test.js|no-undef|count"]],
  ["Testdatei zieht zwei Ordner tief", TEST2, ausnahmen(["test/sicherheit/tief/x.test.js", "no-undef", 2]), ["test/sicherheit/tief/x.test.js|no-undef|count"]],
  ["Testdatei zieht aus test in einen anderen Ordner", TEST2, ausnahmen(["tools/sicherheit/x.test.js", "no-undef", 2]), ["tools/sicherheit/x.test.js|no-undef|count"]],
  ["Testdatei zieht aus dem Bereichsordner zurück nach test", TEST2_BEREICH, TEST2, ["test/x.test.js|no-undef|count"]],
  ["Testdatei im Bereichsordner ohne Vorgänger", {}, TEST2_BEREICH, ["test/sicherheit/x.test.js|no-undef|count"]],
  ["Testdatei im Bereichsordner, alter Eintrag bleibt zusätzlich", TEST2, ausnahmen(["test/x.test.js", "no-undef", 2], ["test/sicherheit/x.test.js", "no-undef", 2]), ["test/sicherheit/x.test.js|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner", A3_TS, ausnahmen(["src/utils/a.ts", "no-undef", 3]), []],
  ["Datei mit Bindestrich zieht aus der Wurzel von src in einen Ordner mit Bindestrich", ausnahmen(["src/zwei-worte.js", "no-undef", 3]), ausnahmen(["src/ziel-ordner/zwei-worte.js", "no-undef", 3]), []],
  ["Eintrag aus der Wurzel von src deckt nur einen von zwei neuen Orten", A3_TS, ausnahmen(["src/utils/a.ts", "no-undef", 3], ["src/zweiter/a.ts", "no-undef", 3]), ["src/zweiter/a.ts|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner, Zähler wächst", A3_TS, ausnahmen(["src/utils/a.ts", "no-undef", 4]), ["src/utils/a.ts|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner, alter Eintrag bleibt zusätzlich", A3_TS, ausnahmen(["src/a.ts", "no-undef", 3], ["src/utils/a.ts", "no-undef", 3]), ["src/utils/a.ts|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner, alter Eintrag schrumpft nur", A3_TS, ausnahmen(["src/a.ts", "no-undef", 1], ["src/utils/a.ts", "no-undef", 2]), ["src/utils/a.ts|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner, Regelname ändert sich", A3_TS, ausnahmen(["src/utils/a.ts", "id-length", 3]), ["src/utils/a.ts|id-length|count"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner und heißt anders", A3_TS, ausnahmen(["src/utils/b.ts", "no-undef", 3]), ["src/utils/b.ts|no-undef|count"]],
  ["Datei zieht aus der Wurzel von src zwei Ordner tief", A3_TS, ausnahmen(["src/utils/tief/a.ts", "no-undef", 3]), ["src/utils/tief/a.ts|no-undef|count"]],
  ["Datei zieht von einem Ordner in src in einen anderen", ausnahmen(["src/alt/a.ts", "no-undef", 3]), ausnahmen(["src/utils/a.ts", "no-undef", 3]), ["src/utils/a.ts|no-undef|count"]],
  ["Datei zieht aus einem Ordner zurück in die Wurzel von src", ausnahmen(["src/utils/a.ts", "no-undef", 3]), A3_TS, ["src/a.ts|no-undef|count"]],
  ["Datei zieht im src-Ordner der Website um", ausnahmen(["apps/web/src/a.js", "no-undef", 3]), ausnahmen(["apps/web/src/lib/a.js", "no-undef", 3]), ["apps/web/src/lib/a.js|no-undef|count"]],
  ["Listeneintrag zieht zweimal vorhanden um", { befunde: ["src/a.js|h1", "src/a.js|h1", "src/c.js|h2"] }, { befunde: ["src/a.ts|h1", "src/a.ts|h1", "src/c.js|h2"] }, []],
  ["Listeneintrag kommt nach dem Umzug einmal öfter vor", { befunde: ["src/a.js|h1", "src/a.js|h1", "src/c.js|h2"] }, { befunde: ["src/a.ts|h1", "src/a.ts|h1", "src/a.ts|h1", "src/c.js|h2"] }, ["befunde|src/a.ts|h1"]],
  ["Listeneintrag zieht nur teilweise nach .ts um", { befunde: ["src/a.js|h1", "src/a.js|h1"] }, { befunde: ["src/a.js|h1", "src/a.ts|h1"] }, ["befunde|src/a.ts|h1"]],
  ["Listeneintrag steht am Ziel schon in der Basis", { befunde: ["src/a.js|h1", "src/a.ts|h1"] }, { befunde: ["src/a.ts|h1", "src/a.ts|h1"] }, ["befunde|src/a.ts|h1"]],
];

for (const [name, vorher, jetzt, gemeldet] of BESTAENDE) {
  test(`SG-21 Bestände: ${name}, gemeldet: ${gemeldet.join(", ") || "nichts"}`, () => {
    assert.deepEqual(gewachsen(vorher, jetzt), gemeldet);
  });
}

const VERSTOESSE = [
  ["Verstoß zieht mit seiner Datei von .js nach .ts um", ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.js"], []],
  ["beide Enden des Verstoßes ziehen um", ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.ts"], []],
  ["alter Verstoß bleibt zusätzlich bestehen", ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/a.js → src/b.js", "a-nicht-nach-b: src/a.ts → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.js"]],
  ["Verstoß einer anderen Datei", ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/c.ts → src/b.js"], ["a-nicht-nach-b: src/c.ts → src/b.js"]],
  ["Verstoß einer anderen Regel", ["a-nicht-nach-b: src/a.js → src/b.js"], ["andere-regel: src/a.ts → src/b.js"], ["andere-regel: src/a.ts → src/b.js"]],
  ["ts zu js", ["a-nicht-nach-b: src/a.ts → src/b.js"], ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/a.js → src/b.js"]],
  ["mjs zu ts", ["a-nicht-nach-b: src/a.mjs → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.js"]],
  ["Verstoß ohne Vorgänger", [], ["a-nicht-nach-b: src/a.js → src/b.js"], ["a-nicht-nach-b: src/a.js → src/b.js"]],
  ["kein Verstoß vorher und nachher", [], [], []],
  ["Testdatei zieht in einen Bereichsordner und bringt einen zweiten Verstoß mit", ["a-nicht-nach-b: test/x.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/x.test.js → src/b.js", "a-nicht-nach-b: test/sicherheit/x.test.js → src/c.js"], ["a-nicht-nach-b: test/sicherheit/x.test.js → src/c.js"]],
  ["Testdatei zieht in einen Bereichsordner und lässt den alten Verstoß zurück", ["a-nicht-nach-b: test/x.test.js → src/b.js"], ["a-nicht-nach-b: test/x.test.js → src/b.js", "a-nicht-nach-b: test/sicherheit/x.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/x.test.js → src/b.js"]],
  ["Testdatei zieht in einen Bereichsordner und heißt danach anders", ["a-nicht-nach-b: test/x.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/y.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/y.test.js → src/b.js"]],
  ["Testdatei kommt aus einem anderen Unterordner", ["a-nicht-nach-b: test/alt/x.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/x.test.js → src/b.js"], ["a-nicht-nach-b: test/sicherheit/x.test.js → src/b.js"]],
  ["Datei zieht aus der Wurzel von src in einen Ordner", ["a-nicht-nach-b: src/a.ts → src/b.js"], ["a-nicht-nach-b: src/utils/a.ts → src/b.js"], []],
  ["Datei aus der Wurzel von src steht zusätzlich in einem Ordner", ["a-nicht-nach-b: src/a.ts → src/b.js"], ["a-nicht-nach-b: src/a.ts → src/b.js", "a-nicht-nach-b: src/utils/a.ts → src/b.js"], ["a-nicht-nach-b: src/utils/a.ts → src/b.js"]],
];

for (const [name, vorher, jetzt, gemeldet] of VERSTOESSE) {
  test(`SG-21 Architektur: ${name}, neu: ${gemeldet.join(", ") || "nichts"}`, () => {
    assert.deepEqual(neueVerstoesse(vorher, jetzt), gemeldet);
  });
}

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

function pruefeStand(schritt, vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "umzug-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, { ".gitignore": "node_modules\n", ...vorher });
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, nachher);
    const { status, stdout } = spawnSync("node", [PRUEFEN, schritt, "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    return { status, zeilen: stdout.split("\n") };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("SG-21 node tools/pruefen.mjs bestaende endet rot und nennt nur die gewachsene Ausnahme, nicht die alte", () => {
  const { status, zeilen } = pruefeStand(
    "bestaende",
    { [SUPPRESSIONS]: json(ausnahmen(["src/alt.js", "no-undef", 2], ["src/a.js", "no-undef", 3])) },
    { [SUPPRESSIONS]: json(ausnahmen(["src/alt.js", "no-undef", 2], ["src/a.ts", "no-undef", 4])) },
  );
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.includes("eingefroren:")),
    ["eslint-suppressions.json: neu oder öfter eingefroren: src/a.ts|no-undef|count"],
  );
  assert.equal(status, 1);
});

test("SG-21 node tools/pruefen.mjs architektur endet rot und nennt nur den neuen Verstoß, nicht den alten", () => {
  const importB = 'import { b } from "./b.js"; export const a = b;\n';
  const { status, zeilen } = pruefeStand(
    "architektur",
    {
      ".dependency-cruiser.cjs": 'module.exports={forbidden:[{name:"a-nicht-nach-b",severity:"error",from:{path:"^src/[ac]"},to:{path:"^src/b"}}]};\n',
      "test/leer.js": "\n",
      "src/b.js": "export const b = 1;\n",
      "src/a.js": importB,
    },
    { "src/c.js": importB },
  );
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("Neuer Architekturverstoß:")),
    ["Neuer Architekturverstoß: a-nicht-nach-b: src/c.js → src/b.js"],
  );
  assert.equal(status, 1);
});

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const MUTANTENZEILE = /^src\/[^\s:]+:\S+ \S+$/gm;

const A_VORHER = ["export function a(wert) {", "  const grenze = 1;", "  return wert > grenze ? 'gross' : 'klein';", "}", ""].join("\n");
const A_NACHHER = ["export function a(wert) {", "  const grenze = 1;", "  return wert >= grenze ? 'gross' : 'klein';", "}", ""].join("\n");
const B_VORHER = ["export function b(wert) {", "  const eins = 1;", "  const zwei = 2;", "  const drei = 3;", "  const vier = 4;", "  const fuenf = 5;", "  return wert === eins;", "}", ""].join("\n");
const B_NACHHER = B_VORHER.replace("return wert === eins;", "return wert !== eins;");
const A_SYNTAXFEHLER = A_VORHER.replace("wert > grenze ? 'gross' : 'klein'", "wert >= ");

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function probeRepo(aenderungen) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutanten-vor-dem-push-"));
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "src/a.js", A_VORHER);
  legeAn(ordner, "src/b.js", B_VORHER);
  legeAn(ordner, "test/a.test.js", "");
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  for (const [pfad, inhalt] of Object.entries(aenderungen)) legeAn(ordner, pfad, inhalt);
  for (const programm of ["npx", "npm"]) {
    legeAn(arbeit, `bin/${programm}`, `#!/bin/sh\necho "${programm} $*" >> "${join(arbeit, "gestartet.txt")}"\nexit 1\n`);
    chmodSync(join(arbeit, "bin", programm), AUSFUEHRBAR);
  }
  return { arbeit, ordner, basis };
}

function mutanten(probe) {
  const gestartet = join(probe.arbeit, "gestartet.txt");
  const githubOutput = join(probe.arbeit, "github-output.txt");
  writeFileSync(githubOutput, "");
  const umgebung = umgebungOhneGit({ PATH: `${join(probe.arbeit, "bin")}${delimiter}${process.env.PATH}`, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: githubOutput });
  const lauf = spawnSync(process.execPath, [PRUEFEN, "mutanten", "--basis", probe.basis], { cwd: probe.ordner, env: umgebung, encoding: "utf8" });
  return {
    status: lauf.status,
    zeilen: lauf.stdout.split("\n"),
    ausgabe: lauf.stdout + lauf.stderr,
    gestartet: existsSync(gestartet) ? readFileSync(gestartet, "utf8") : "",
    githubOutput: readFileSync(githubOutput, "utf8"),
  };
}

function quelldateien({ ordner }) {
  const namen = readdirSync(join(ordner, "src"), { recursive: true }).sort();
  return Object.fromEntries(namen.map((name) => [`src/${name}`, readFileSync(join(ordner, "src", name), "utf8")]));
}

function mitProbe(aenderungen, pruefung) {
  const probe = probeRepo(aenderungen);
  try {
    pruefung(probe);
  } finally {
    rmSync(probe.arbeit, { recursive: true, force: true });
  }
}

const ZWEI_DATEIEN_GEAENDERT = { "src/a.js": A_NACHHER, "src/b.js": B_NACHHER };

test("mutanten listet zu wert >= grenze ? 'gross' : 'klein' und wert !== eins jeden Fehler mit Datei, Zeile und Art und ist grün", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = mutanten(probe);
    assert.deepEqual((lauf.ausgabe.match(MUTANTENZEILE) ?? []).sort(), [
      "src/a.js:3 ConditionalExpression",
      "src/a.js:3 ConditionalExpression",
      "src/a.js:3 EqualityOperator",
      "src/a.js:3 EqualityOperator",
      "src/a.js:3 StringLiteral",
      "src/a.js:3 StringLiteral",
      "src/b.js:7 ConditionalExpression",
      "src/b.js:7 ConditionalExpression",
      "src/b.js:7 EqualityOperator",
    ], lauf.ausgabe);
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
});

test("mutanten nennt nach der Liste die Anzahl je Datei und zuletzt 9 Mutanten, 5 Teile", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = mutanten(probe);
    const letzteStelle = lauf.zeilen.findLastIndex((zeile) => /^src\/[^\s:]+:\d+ /.test(zeile));
    assert.deepEqual(lauf.zeilen.slice(letzteStelle + 1, letzteStelle + 4), ["src/a.js: 6 Mutanten", "src/b.js: 3 Mutanten", "9 Mutanten, 5 Teile"], lauf.ausgabe);
  });
});

test("mutanten startet weder npx noch npm", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = mutanten(probe);
    assert.equal(lauf.gestartet, "", `Erwartet: mutanten startet kein anderes Programm.\n${lauf.ausgabe}`);
  });
});

test("mutanten schreibt die Zahl der Teile nicht nach GITHUB_OUTPUT", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = mutanten(probe);
    assert.equal(lauf.status, 0, lauf.ausgabe);
    assert.equal(lauf.githubOutput, "");
  });
});

test("ohne geänderte Zeile unter src meldet mutanten 0 Mutanten, 1 Teile und ist grün", () => {
  mitProbe({ "test/a.test.js": "export {};\n" }, (probe) => {
    const lauf = mutanten(probe);
    assert.ok(lauf.zeilen.includes("0 Mutanten, 1 Teile"), `Erwartet: mutanten meldet „0 Mutanten, 1 Teile“.\n${lauf.ausgabe}`);
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
});

test("nach mutanten ist jede Datei unter src zeichengleich, auch eine geänderte und eine neue, die nicht eingecheckt sind", () => {
  mitProbe({ "src/a.js": A_NACHHER, "src/neu.js": "export const neu = 1 > 0;\n" }, (probe) => {
    const lauf = mutanten(probe);
    assert.equal(lauf.status, 0, lauf.ausgabe);
    assert.deepEqual(quelldateien(probe), { "src/a.js": A_NACHHER, "src/b.js": B_VORHER, "src/neu.js": "export const neu = 1 > 0;\n" });
  });
});

test("hat die geänderte Zeile 3 von src/a.js einen Syntaxfehler, ist mutanten rot und nennt Datei und Stelle", () => {
  mitProbe({ "src/a.js": A_SYNTAXFEHLER }, (probe) => {
    const lauf = mutanten(probe);
    assert.match(lauf.ausgabe, /src\/a\.js[^\n]*\b3:\d+/, "Erwartet: die Meldung nennt src/a.js und die Stelle in Zeile 3");
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
  });
});

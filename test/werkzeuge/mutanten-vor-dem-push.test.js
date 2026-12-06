import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const MUTANTENZEILE = /^src\/[^\s:]+:(?:\d+|\?) \S+$/gm;
const ZAEHLZEILE = /^\d+ Mutanten, \d+ Teile$/gm;
const LEERER_GRAPH = JSON.stringify({ modules: [], summary: { violations: [] } });

const A_VORHER = ["export function a(wert) {", "  const grenze = 1;", "  return wert > grenze ? 'gross' : 'klein';", "}", ""].join("\n");
const A_NACHHER = ["export function a(wert) {", "  const grenze = 1;", "  return wert >= grenze ? 'gross' : 'klein';", "}", ""].join("\n");
const B_VORHER = ["export function b(wert) {", "  const eins = 1;", "  const zwei = 2;", "  const drei = 3;", "  const vier = 4;", "  const fuenf = 5;", "  return wert === eins;", "}", ""].join("\n");
const B_NACHHER = B_VORHER.replace("return wert === eins;", "return wert !== eins;");
const C_INHALT = "export const c = 1;\n";

const STRYKER_ATTRAPPE = [
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  "appendFileSync(process.env.NPX_PROTOKOLL, `${process.argv.slice(2).join(' ')}\\n`);",
  "if (process.argv[2] === 'stryker') {",
  "  const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "  writeFileSync(konfiguration.jsonReporter.fileName, process.env.BERICHT);",
  "  for (const [pfad, inhalt] of JSON.parse(process.env.STRYKER_SCHREIBT ?? '[]')) writeFileSync(pfad, inhalt);",
  "  process.exitCode = Number(process.env.STRYKER_EXIT ?? 0);",
  "}",
  "",
].join("\n");
const NPM_ATTRAPPE = ['import { appendFileSync } from "node:fs";', "appendFileSync(process.env.NPM_PROTOKOLL, `${process.argv.slice(2).join(' ')}\\n`);", ""].join("\n");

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

function mutant(id, zeile, mutatorName) {
  return { id, mutatorName, replacement: "ersatz", location: { start: { line: zeile, column: 1 }, end: { line: zeile, column: 2 } } };
}

const BERICHT_DREI = {
  files: {
    "src/a.js": { mutants: [mutant("0", 3, "ConditionalExpression"), mutant("1", 3, "StringLiteral")] },
    "src/b.js": { mutants: [mutant("2", 7, "EqualityOperator")] },
  },
};

function probeRepo(aenderungen) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutanten-vor-dem-push-"));
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, ".gitignore", "node_modules\n");
  legeAn(ordner, "src/a.js", A_VORHER);
  legeAn(ordner, "src/b.js", B_VORHER);
  legeAn(ordner, "src/c.js", C_INHALT);
  legeAn(ordner, "test/a.test.js", "");
  legeAn(ordner, "tools/katalog-pruefen.mjs", "");
  legeAn(ordner, "node_modules/.bin/depcruise", `#!/bin/sh\necho '${LEERER_GRAPH}'\n`);
  chmodSync(join(ordner, "node_modules/.bin/depcruise"), AUSFUEHRBAR);
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  for (const [pfad, inhalt] of Object.entries(aenderungen)) legeAn(ordner, pfad, inhalt);
  legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE);
  legeAn(arbeit, "npm.mjs", NPM_ATTRAPPE);
  legeAn(arbeit, "bin/npx", `#!/bin/sh\nnode "${join(arbeit, "stryker.mjs")}" "$@"\n`);
  legeAn(arbeit, "bin/npm", `#!/bin/sh\nnode "${join(arbeit, "npm.mjs")}" "$@"\n`);
  chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
  chmodSync(join(arbeit, "bin/npm"), AUSFUEHRBAR);
  return { arbeit, ordner, basis };
}

function rufe(probe, args, { bericht = BERICHT_DREI, schreibt = [], strykerExit = 0, name = "lauf" } = {}) {
  const protokolle = { npx: join(probe.arbeit, `${name}-npx.txt`), npm: join(probe.arbeit, `${name}-npm.txt`), ausgabe: join(probe.arbeit, `${name}-github-output.txt`) };
  writeFileSync(protokolle.ausgabe, "");
  const umgebung = umgebungOhneGit({
    PATH: `${join(probe.arbeit, "bin")}${delimiter}${process.env.PATH}`,
    GITHUB_ACTIONS: "true",
    GITHUB_OUTPUT: protokolle.ausgabe,
    NPX_PROTOKOLL: protokolle.npx,
    NPM_PROTOKOLL: protokolle.npm,
    BERICHT: JSON.stringify(bericht),
    STRYKER_SCHREIBT: JSON.stringify(schreibt),
    STRYKER_EXIT: String(strykerExit),
  });
  delete umgebung.__STRYKER_ACTIVE_MUTANT__;
  delete umgebung.MUTATION_ABDECKUNG;
  const lauf = spawnSync(process.execPath, [PRUEFEN, ...args, "--basis", probe.basis], { cwd: probe.ordner, env: umgebung, encoding: "utf8" });
  const lies = (pfad) => (existsSync(pfad) ? readFileSync(pfad, "utf8").split("\n").filter((zeile) => zeile !== "") : []);
  return { status: lauf.status, stdout: lauf.stdout, ausgabe: lauf.stdout + lauf.stderr, npx: lies(protokolle.npx), npm: lies(protokolle.npm), githubOutput: readFileSync(protokolle.ausgabe, "utf8") };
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

test("der Standardlauf ohne Schritt endet mit dem Schritt mutanten nach den Tests", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, []);
    const ueberschriften = [...lauf.stdout.matchAll(/^# (\S+)$/gm)].map(([, name]) => name);
    assert.deepEqual(ueberschriften.slice(-2), ["tests", "mutanten"], `Erwartet: der Standardlauf endet mit „# tests“ und danach „# mutanten“, gefunden: ${ueberschriften.join(", ")}`);
  });
});

test("mutanten listet je Mutant Datei, Zeile und Mutator, je Datei die Anzahl und am Ende 3 Mutanten, 2 Teile und bleibt grün", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"]);
    const erwartet = ["src/a.js:3 ConditionalExpression", "src/a.js:3 StringLiteral", "src/b.js:7 EqualityOperator", "src/a.js: 2 Mutanten", "src/b.js: 1 Mutanten", "3 Mutanten, 2 Teile"];
    const zeilen = lauf.stdout.split("\n");
    for (const zeile of erwartet) assert.ok(zeilen.includes(zeile), `Erwartet: mutanten gibt die Zeile „${zeile}“ aus.\n${lauf.ausgabe}`);
    const zaehlzeile = zeilen.indexOf("3 Mutanten, 2 Teile");
    for (const zeile of erwartet.slice(0, -1)) assert.ok(zeilen.indexOf(zeile) < zaehlzeile, `„${zeile}“ steht vor der Zählzeile`);
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
});

test("ein Mutant nur mit id wird von mutanten und mutation --zaehlen mitgezählt und als src/quelle.mjs:? ? gelistet", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const bericht = { files: { "src/quelle.mjs": { mutants: [{ id: "0" }] } } };
    const zaehlen = rufe(probe, ["mutation", "--zaehlen"], { bericht, name: "zaehlen" });
    const vorschau = rufe(probe, ["mutanten"], { bericht, name: "vorschau" });
    assert.equal(zaehlen.status, 0, zaehlen.ausgabe);
    assert.match(zaehlen.stdout, /^1 Mutanten, 1 Teile$/m);
    assert.ok(vorschau.stdout.split("\n").includes("src/quelle.mjs:? ?"), `Erwartet: mutanten listet den Mutanten ohne Ort als „src/quelle.mjs:? ?“.\n${vorschau.ausgabe}`);
    assert.match(vorschau.stdout, /^1 Mutanten, 1 Teile$/m);
    assert.equal(vorschau.status, 0, vorschau.ausgabe);
  });
});

test("mutanten nennt dieselbe Zählzeile und dieselben Mutanten wie mutation --zaehlen, ohne GITHUB_OUTPUT und ohne Testlauf", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const zaehlen = rufe(probe, ["mutation", "--zaehlen"], { name: "zaehlen" });
    const vorschau = rufe(probe, ["mutanten"], { name: "vorschau" });
    assert.equal(zaehlen.status, 0, zaehlen.ausgabe);
    const vorschauMutanten = vorschau.stdout.match(MUTANTENZEILE) ?? [];
    assert.equal(vorschauMutanten.length, 3, `Erwartet: mutanten listet 3 Mutanten.\n${vorschau.ausgabe}`);
    assert.deepEqual(vorschauMutanten, zaehlen.stdout.match(MUTANTENZEILE) ?? [], "Erwartet: mutation --zaehlen nennt dieselben Mutantenzeilen wie mutanten");
    assert.deepEqual(vorschau.stdout.match(ZAEHLZEILE), zaehlen.stdout.match(ZAEHLZEILE));
    assert.equal(vorschau.githubOutput, "", "mutanten schreibt nichts nach GITHUB_OUTPUT");
    assert.deepEqual(vorschau.npx.filter((aufruf) => aufruf.startsWith("stryker run ")).length, 1, "Stryker läuft genau einmal");
    assert.deepEqual(vorschau.npm, [], "mutanten startet keinen Testlauf");
    assert.equal(vorschau.status, 0, vorschau.ausgabe);
  });
});

test("ohne geänderte Zeile unter src meldet mutanten 0 Mutanten, 1 Teile, startet npx nicht und ist grün", () => {
  mitProbe({ "test/a.test.js": "export {};\n" }, (probe) => {
    const lauf = rufe(probe, ["mutanten"]);
    assert.ok(lauf.stdout.split("\n").includes("0 Mutanten, 1 Teile"), `Erwartet: mutanten meldet „0 Mutanten, 1 Teile“.\n${lauf.ausgabe}`);
    assert.deepEqual(lauf.npx, []);
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
});

test("scheitert der Stryker-Lauf, ist mutanten rot und nennt Stryker als Ursache", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"], { strykerExit: 1 });
    assert.ok(lauf.npx.some((aufruf) => aufruf.startsWith("stryker run ")), `Erwartet: mutanten startet Stryker.\n${lauf.ausgabe}`);
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.match(lauf.ausgabe, /stryker/i);
  });
});

test("ändert der Stryker-Lauf eine committete Datei unter src, ist mutanten rot, nennt sie und hinterlässt sie unverändert", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"], { schreibt: [["src/c.js", "export const c = stryMutAct_9fa48('0') ? 0 : 1;\n"]] });
    assert.ok(lauf.npx.some((aufruf) => aufruf.startsWith("stryker run ")), `Erwartet: mutanten startet Stryker.\n${lauf.ausgabe}`);
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.match(lauf.ausgabe, /src\/c\.js/, "Erwartet: die Meldung nennt die veränderte Datei src/c.js");
    assert.equal(readFileSync(join(probe.ordner, "src/c.js"), "utf8"), C_INHALT, "Erwartet: src/c.js hat nach dem Lauf wieder den Inhalt von vorher");
  });
});

test("legt der Stryker-Lauf eine neue Datei unter src an, ist mutanten rot und nennt sie", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"], { schreibt: [["src/neu.js", "export {};\n"]] });
    assert.ok(lauf.npx.some((aufruf) => aufruf.startsWith("stryker run ")), `Erwartet: mutanten startet Stryker.\n${lauf.ausgabe}`);
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.match(lauf.ausgabe, /src\/neu\.js/, "Erwartet: die Meldung nennt die neue Datei src/neu.js");
  });
});

test("ändert der Stryker-Lauf eine nicht committete Datei unter src, ist mutanten rot und die Datei hat danach den Inhalt von vorher", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"], { schreibt: [["src/a.js", "export function a() { return stryMutAct_9fa48('0'); }\n"]] });
    assert.ok(lauf.npx.some((aufruf) => aufruf.startsWith("stryker run ")), `Erwartet: mutanten startet Stryker.\n${lauf.ausgabe}`);
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.equal(readFileSync(join(probe.ordner, "src/a.js"), "utf8"), A_NACHHER, "Erwartet: src/a.js hat nach dem Lauf wieder den nicht committeten Inhalt von vorher");
  });
});

test("mit nicht committeten Änderungen und einem Stryker-Lauf, der alles zurückschreibt, listet mutanten die Mutanten und lässt src/a.js unverändert", () => {
  mitProbe(ZWEI_DATEIEN_GEAENDERT, (probe) => {
    const lauf = rufe(probe, ["mutanten"], { schreibt: [["src/a.js", "export function a() { return stryMutAct_9fa48('0'); }\n"], ["src/a.js", A_NACHHER]] });
    assert.ok(lauf.stdout.split("\n").includes("src/a.js:3 ConditionalExpression"), `Erwartet: mutanten listet „src/a.js:3 ConditionalExpression“.\n${lauf.ausgabe}`);
    assert.equal(lauf.status, 0, lauf.ausgabe);
    assert.equal(readFileSync(join(probe.ordner, "src/a.js"), "utf8"), A_NACHHER);
  });
});

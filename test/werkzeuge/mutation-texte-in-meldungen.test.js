import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";

const HERMES = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(HERMES, "tools/pruefen.mjs");
const TEXT_MUTATOR = "StringLiteral";
const BEDINGUNG_MUTATOREN = ["ConditionalExpression", "EqualityOperator"];

const KOPF_A = [
  'import { Klammer } from "./fehler.js";',
  "class Kaputt extends Error {}",
  "class Nachricht {}",
  "export function f(a, b, fehler) {",
];
const KOPF_I18N = ["export function g(a) {"];
const FUSS = ["  return a;", "}", ""];
const FEHLER_DATEI = ["export class Grundfehler extends Error {}", "export class Klammer extends Grundfehler {}", ""].join("\n");

const FAELLE_A = [
  { fall: "ein Text in console.log", zeile: '  console.log("x");', textMutiert: false },
  { fall: "ein Template-Literal mit ${…} in console.error", zeile: "  console.error(`a ${b}`);", textMutiert: false },
  { fall: "der Text in console.log hinter einer Bedingung", zeile: '  if (a > 1) console.log("x");', textMutiert: false, bedingung: true },
  { fall: "ein Text in new Error", zeile: '  if (a === 0) throw new Error("y");', textMutiert: false, bedingung: true },
  { fall: "ein Text in einem eingebauten Fehlertyp", zeile: '  if (a === 2) throw new TypeError("z");', textMutiert: false, bedingung: true },
  { fall: "ein Text in einer eigenen Klasse, die von Error erbt", zeile: '  if (a === 3) throw new Kaputt("w");', textMutiert: false, bedingung: true },
  { fall: "ein Text in einer Klasse aus einer anderen Datei unter src/, die über eine Zwischenstufe von Error erbt", zeile: '  if (a === 4) throw new Klammer("k");', textMutiert: false, bedingung: true },
  { fall: "ein throw ohne Literal", zeile: "  if (a === 5) throw fehler;", textMutiert: false, bedingung: true },
  { fall: "ein Text in new einer Klasse, die nicht von Error erbt", zeile: '  if (a === 6) return new Nachricht("n");', textMutiert: true, bedingung: true },
  { fall: "ein Text in einem Objekt", zeile: '  if (a === 7) return { status: "x" };', textMutiert: true, bedingung: true },
  { fall: "ein zurückgegebener Text", zeile: '  if (a === 8) return "t";', textMutiert: true, bedingung: true },
];
const FAELLE_I18N = [
  { fall: "ein Text in new Error unter src/i18n/", zeile: '  if (a === 0) throw new Error("y");', textMutiert: true, bedingung: true },
  { fall: "ein Text in console.log unter src/i18n/", zeile: '  console.log("x");', textMutiert: true },
];

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !["TEIL", "TEILE", "__STRYKER_ACTIVE_MUTANT__"].includes(name));
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function baueRepo(arbeit, basisDateien, geaenderteDateien) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "package.json", JSON.stringify({ type: "module" }));
  legeAn(ordner, "test/a.test.js", "");
  for (const [pfad, inhalt] of Object.entries(basisDateien)) legeAn(ordner, pfad, inhalt);
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  symlinkSync(join(HERMES, "node_modules"), join(ordner, "node_modules"));
  symlinkSync(join(HERMES, "tools"), join(ordner, "tools"));
  for (const [pfad, inhalt] of Object.entries(geaenderteDateien)) legeAn(ordner, pfad, inhalt);
  return { ordner, basis };
}

function pruefen({ ordner, basis }, ...aufruf) {
  const lauf = spawnSync(process.execPath, [PRUEFEN, ...aufruf, "--basis", basis], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" });
  return { status: lauf.status, text: lauf.stdout + lauf.stderr };
}

const quelle = (kopf, faelle) => [...kopf, ...faelle.map(({ zeile }) => zeile), ...FUSS].join("\n");
const zeilennummer = (kopf, index) => kopf.length + index + 1;

let arbeit;
let repo;
let zaehlung;

before(() => {
  arbeit = mkdtempSync(join(tmpdir(), "mutation-texte-"));
  repo = baueRepo(
    arbeit,
    { "src/a.js": quelle(KOPF_A, []), "src/i18n/b.js": quelle(KOPF_I18N, []), "src/fehler.js": FEHLER_DATEI },
    { "src/a.js": quelle(KOPF_A, FAELLE_A), "src/i18n/b.js": quelle(KOPF_I18N, FAELLE_I18N) },
  );
  zaehlung = pruefen(repo, "mutation", "--zaehlen");
});

after(() => {
  rmSync(arbeit, { recursive: true, force: true });
});

function mutatorenAuf(datei, nummer) {
  assert.equal(zaehlung.status, 0, zaehlung.text);
  const muster = new RegExp(`^${datei.replaceAll(".", "\\.")}:${nummer} (\\S+)$`, "gm");
  return [...zaehlung.text.matchAll(muster)].map(([, mutator]) => mutator);
}

for (const [datei, kopf, faelle] of [["src/a.js", KOPF_A, FAELLE_A], ["src/i18n/b.js", KOPF_I18N, FAELLE_I18N]]) {
  for (const [index, { fall, zeile, textMutiert, bedingung }] of faelle.entries()) {
    const erwartung = textMutiert ? "wird mutiert" : "wird nicht mutiert";
    test(`mutation --zaehlen: ${fall} ${erwartung} (${datei}: ${zeile.trim()})`, () => {
      const mutatoren = mutatorenAuf(datei, zeilennummer(kopf, index));
      assert.equal(mutatoren.includes(TEXT_MUTATOR), textMutiert, `${datei}:${zeilennummer(kopf, index)} „${zeile.trim()}“: Text ${erwartung}, gezählt: ${mutatoren.join(", ") || "nichts"}`);
      if (bedingung) for (const mutator of BEDINGUNG_MUTATOREN) assert.ok(mutatoren.includes(mutator), `Die Bedingung in „${zeile.trim()}“ wird weiter mutiert (${mutator}), gezählt: ${mutatoren.join(", ")}`);
    });
  }
}

const genannteMutanten = (text) => (text.match(/^src\/[^\s:]+:\d+ \S+$/gm) ?? []).sort();
const zaehlzeile = (text) => text.match(/^\d+ Mutanten, \d+ Teile$/m)?.[0];

test("mutanten nennt vor dem Push dieselben Fehler und dieselbe Zählzeile wie mutation --zaehlen in der CI, ausgenommene Texte fehlen in beiden", () => {
  const vorschau = pruefen(repo, "mutanten");
  assert.equal(zaehlung.status, 0, zaehlung.text);
  assert.equal(vorschau.status, 0, vorschau.text);
  assert.notEqual(zaehlzeile(zaehlung.text), undefined, zaehlung.text);
  assert.deepEqual(genannteMutanten(vorschau.text), genannteMutanten(zaehlung.text));
  assert.equal(zaehlzeile(vorschau.text), zaehlzeile(zaehlung.text));
});

test("Ein Lauf mutation auf einer Änderung nur am Text in throw new Error meldet den leeren Lauf und ist grün", () => {
  const eigeneArbeit = mkdtempSync(join(tmpdir(), "mutation-texte-leer-"));
  try {
    const kopf = ["export function f() {"];
    const eigenesRepo = baueRepo(eigeneArbeit, { "src/a.js": [...kopf, '  throw new Error("alt");', "}", ""].join("\n") }, { "src/a.js": [...kopf, '  throw new Error("y");', "}", ""].join("\n") });
    const lauf = pruefen(eigenesRepo, "mutation");
    assert.match(lauf.text, /Leerer Lauf: keine Mutanten auf geänderten Zeilen unter src\/, nichts geprüft\./, `Nur ein ausgenommener Text geändert: der Lauf ist leer. Ausgabe: ${lauf.text}`);
    assert.doesNotMatch(lauf.text, /ohne Ergebnis/);
    assert.equal(lauf.status, 0, lauf.text);
  } finally {
    rmSync(eigeneArbeit, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const HOOK = fileURLToPath(new URL("../../.claude/hooks/sofort-pruefen.mjs", import.meta.url));
const PROJEKTKONFIGURATION = pathToFileURL(fileURLToPath(new URL("../../eslint.config.js", import.meta.url))).href;
const ZEITGRENZE = { timeout: 120_000 };
const VERSTOSS_EXIT = 2;
const LEER = "";
const WEG = /So geht es richtig: \S/;
const ECHTE_CI = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
const EINGABE_SPAETER_SEKUNDEN = "0.5";
const DATEIEN_WEIT_UEBER_DER_ALTEN_GRENZE = 100;
const arbeitsbaeume = [];

after(() => {
  for (const ordner of arbeitsbaeume) rmSync(ordner, { recursive: true, force: true });
});

function ohneGitUmgebung() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
}

function git(ordner, ...args) {
  const lauf = spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", ...args], { cwd: ordner, encoding: "utf8", env: ohneGitUmgebung() });
  assert.equal(lauf.status, 0, lauf.stderr);
}

function arbeitsbaum(dateien, { zweig } = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "sofort-schnell-"));
  arbeitsbaeume.push(ordner);
  writeFileSync(join(ordner, "package.json"), '{"type":"module"}\n');
  writeFileSync(join(ordner, "eslint.config.js"), `export { default } from "${PROJEKTKONFIGURATION}";\n`);
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
  if (zweig !== undefined) {
    git(ordner, "init", "-q", "-b", zweig);
    git(ordner, "add", "-A");
    git(ordner, "commit", "-q", "-m", "basis");
    git(ordner, "update-ref", "refs/remotes/hermes/master", "HEAD");
  }
  return ordner;
}

function hook(ordner, pfad) {
  const eingabe = JSON.stringify({ cwd: ordner, tool_input: { file_path: join(ordner, pfad) } });
  return skriptLauf(`Hook sofort-pruefen für ${pfad}`, ["node", HOOK], { input: eingabe, env: ohneGitUmgebung() });
}

function hookMitSpaeterEingabe(ordner, pfad) {
  const eingabe = JSON.stringify({ cwd: ordner, tool_input: { file_path: join(ordner, pfad) } });
  const befehl = '(sleep "$1"; printf %s "$2") | node "$3"';
  return skriptLauf(`Hook sofort-pruefen für ${pfad} mit später Eingabe`, ["sh", "-c", befehl, "sh", EINGABE_SPAETER_SEKUNDEN, eingabe, HOOK], { env: ohneGitUmgebung() });
}

function still(lauf, name) {
  assert.equal(lauf.status, 0, name);
  assert.equal(lauf.stderr, LEER, name);
  assert.equal(lauf.stdout, LEER, name);
}

test("Syntaxfehler in src/ und scripts/ wird mit Datei, Zeile und Weg gemeldet", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({
    "src/kaputt.js": "export const NAME = 1;\nexport const = ;\n",
    "scripts/kaputt.mjs": "const = 1;\n",
    "scripts/ganz.mjs": "export const NAME = 1;\n",
  });
  const src = await hook(ordner, "src/kaputt.js");
  assert.equal(src.status, VERSTOSS_EXIT);
  assert.match(src.stderr, /^src\/kaputt\.js:2 {2}syntax {2}SyntaxError[^\n]*So geht es richtig: \S/m);
  const skripte = await hook(ordner, "scripts/kaputt.mjs");
  assert.equal(skripte.status, VERSTOSS_EXIT);
  assert.match(skripte.stderr, /^scripts\/kaputt\.mjs:1 {2}syntax {2}SyntaxError[^\n]*So geht es richtig: \S/m);
  still(await hook(ordner, "scripts/ganz.mjs"), "scripts/ganz.mjs");
});

test("Kommt die Eingabe erst nach dem Start des Hooks an, meldet er den Syntaxfehler trotzdem", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({ "src/kaputt.js": "const = 1;\n" });
  const lauf = await hookMitSpaeterEingabe(ordner, "src/kaputt.js");
  assert.equal(lauf.status, VERSTOSS_EXIT, "der Hook hat die Eingabe nicht abgewartet und nichts geprüft");
  assert.match(lauf.stderr, /^src\/kaputt\.js:1 {2}syntax {2}SyntaxError/m);
});

test("Syntax wird nur fuer js und mjs unter src/ und scripts/ geprueft", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({ "tools/kaputt.mjs": "const = 1;\n", "src/kaputt.ts": "const = 1;\n", "src/kaputt.json": "{\n" });
  assert.doesNotMatch((await hook(ordner, "tools/kaputt.mjs")).stderr, /syntax/);
  assert.doesNotMatch((await hook(ordner, "src/kaputt.json")).stderr, /syntax/);
  assert.doesNotMatch((await hook(ordner, "src/kaputt.ts")).stderr, /ENOENT|syntax {2}/);
});

function suppressions(anzahl) {
  return JSON.stringify({ "src/a.js": { "hermes/keine-kommentare": { count: anzahl } } });
}

test("ein eingefrorener Bestand, der waechst, wird gemeldet; unveraendert bleibt er still", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({ "eslint-suppressions.json": suppressions(1) }, { zweig: "system/probe" });
  still(await hook(ordner, "eslint-suppressions.json"), "unveraendert");
  writeFileSync(join(ordner, "eslint-suppressions.json"), suppressions(2));
  const lauf = await hook(ordner, "eslint-suppressions.json");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^eslint-suppressions\.json:1 {2}eingefrorene-bestaende {2}[^\n]*hermes\/keine-kommentare/m);
  assert.match(lauf.stderr, WEG);
  writeFileSync(join(ordner, "eslint-suppressions.json"), suppressions(0));
  still(await hook(ordner, "eslint-suppressions.json"), "geschrumpft");
});

test("ein neuer Eintrag in einem Bestand unter tools/basis wird gemeldet", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({ "tools/basis/zeitglieder-bestand.json": "{}\n" }, { zweig: "system/probe" });
  writeFileSync(join(ordner, "tools/basis/zeitglieder-bestand.json"), JSON.stringify({ "test/a.test.js": 1 }));
  const lauf = await hook(ordner, "tools/basis/zeitglieder-bestand.json");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^tools\/basis\/zeitglieder-bestand\.json:1 {2}eingefrorene-bestaende/m);
});

function vieleToolsDateien() {
  return Object.fromEntries(Array.from({ length: DATEIEN_WEIT_UEBER_DER_ALTEN_GRENZE }, (_, nummer) => [`tools/probe-${nummer}.mjs`, `export const PROBE = ${nummer};\n`]));
}

function ohneWachstumsbremse(lauf, name) {
  assert.doesNotMatch(lauf.stderr, /wachstumsbremse/, `${name}: die Wachstumsbremse ist entfallen, der Hook meldet keine Dateizahl mehr`);
  still(lauf, name);
}

test("Hook meldet bei 100 Dateien unter tools/ mit der echten ci.yml keine Wachstumsbremse und bleibt still", ZEITGRENZE, async () => {
  const ordner = arbeitsbaum({ ...vieleToolsDateien(), ".github/workflows/ci.yml": ECHTE_CI }, { zweig: "system/probe" });
  ohneWachstumsbremse(await hook(ordner, "tools/probe-99.mjs"), "100 Dateien unter tools/ mit der echten ci.yml");
});

const SCHRANKE = [
  ["gitleaks.toml", "paket/1-x", false],
  ["eslint.config.js", "paket/1-x", false],
  [".claude/hooks/lib.mjs", "paket/1-x", false],
  ["tools/eslint-rules/index.js", "paket/1-x", false],
  ["CLAUDE.md", "paket/1-x", false],
  ["gitleaks.toml", "system/3477-x", false],
  ["gitleaks.toml", "dependabot/npm/x", false],
  ["tools/andere.mjs", "paket/1-x", false],
  ["docs/x.md", "paket/1-x", false],
  ["tools/github.mjs", "paket/1-x", false],
];

for (const [pfad, zweig, gemeldet] of SCHRANKE) {
  test(`Freigabe-Schranke: ${pfad} auf ${zweig} ${gemeldet ? "wird gemeldet" : "bleibt still"}`, ZEITGRENZE, async () => {
    const ordner = arbeitsbaum({ [pfad]: "x\n" }, { zweig });
    const lauf = await hook(ordner, pfad);
    if (!gemeldet) return still(lauf, `${pfad} auf ${zweig} bleibt still, eine Freigabe-Schranke gibt es nicht mehr`);
    assert.equal(lauf.status, VERSTOSS_EXIT);
    assert.match(lauf.stderr, new RegExp(`^${pfad.replaceAll(".", "\\.")}:1 {2}freigabe-schranke {2}[^\\n]*Prüfregel[^\\n]*${zweig.replace("/", "\\/")}`, "m"));
    assert.match(lauf.stderr, WEG);
    assert.match(lauf.stderr, /nie umbenennen/);
  });
}

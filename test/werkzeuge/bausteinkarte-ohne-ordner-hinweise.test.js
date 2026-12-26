import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const PROJEKTKONFIGURATION = pathToFileURL(join(WURZEL, "eslint.config.js")).href;
const ZEITGRENZE = { timeout: 240_000 };
const KARTE = "tools/bausteine.json";
const arbeitsbaeume = [];

after(() => {
  for (const ordner of arbeitsbaeume) rmSync(ordner, { recursive: true, force: true, maxRetries: 3 });
});

function ohneGitUmgebung() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
}

function git(ordner, ...args) {
  const lauf = spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", ...args], { cwd: ordner, encoding: "utf8", env: ohneGitUmgebung() });
  assert.equal(lauf.status, 0, lauf.stderr);
}

function einchecken(ordner) {
  git(ordner, "init", "-q", "-b", "paket/probe");
  writeFileSync(join(ordner, ".git/info/exclude"), "/node_modules\n");
  git(ordner, "add", "-A");
  git(ordner, "commit", "-q", "-m", "basis");
  git(ordner, "update-ref", "refs/remotes/hermes/master", "HEAD");
  symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
}

function schreiben(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

const KARTE_PROBE = {
  schichten: [["texte", "basis"], ["web", "start"]],
  bausteine: [
    { baustein: "texte", zweck: "Texte.", quellen: ["src/i18n/"], eingaenge: ["src/i18n/index.js"], nutzt: [] },
    { baustein: "basis", zweck: "Basis.", quellen: ["src/util.js"], eingaenge: "alle", nutzt: [] },
    { baustein: "web", zweck: "Web-Routen.", quellen: ["src/routes/"], eingaenge: ["src/routes/a.js"], nutzt: [] },
    { baustein: "start", zweck: "Start.", quellen: ["src/start.js"], eingaenge: ["src/start.js"], nutzt: [] },
  ],
  altlast: [],
  javascriptBestand: ["src/i18n/index.js", "src/routes/a.js", "src/start.js", "src/util.js"],
};
const QUELLEN = {
  "src/i18n/index.js": "export const TEXT = 1;\n",
  "src/routes/a.js": "export const A = 1;\n",
  "src/start.js": "export const START = 1;\n",
  "src/util.js": "export const UTIL = 1;\n",
};

function baumOhneOrdnerHinweise(dateien = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "bausteinkarte-ohne-hinweise-"));
  arbeitsbaeume.push(ordner);
  schreiben(ordner, {
    "package.json": '{"type":"module"}\n',
    "eslint.config.js": `export { default } from "${PROJEKTKONFIGURATION}";\n`,
    ".dependency-cruiser.cjs": readFileSync(join(WURZEL, ".dependency-cruiser.cjs")),
    [KARTE]: JSON.stringify(KARTE_PROBE),
    "test/leer.js": "export const LEER = 1;\n",
    ...QUELLEN,
    ...dateien,
  });
  einchecken(ordner);
  return ordner;
}

function architektur(ordner) {
  return skriptLauf("pruefen.mjs architektur", ["node", PRUEFEN, "architektur"], { cwd: ordner, env: ohneGitUmgebung() });
}

test("ohne jede CLAUDE.md unter src nennt die Architekturprüfung keine CLAUDE.md und ist grün", ZEITGRENZE, async () => {
  const lauf = await architektur(baumOhneOrdnerHinweise());
  assert.doesNotMatch(lauf.stdout + lauf.stderr, /CLAUDE\.md/, "ohne Ordner-Hinweise darf die Architekturprüfung keine CLAUDE.md verlangen");
  assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
});

test("ohne CLAUDE.md unter src wird eine Datei ohne Baustein weiter als gehört zu keinem Baustein gemeldet", ZEITGRENZE, async () => {
  const karteMitLoserDatei = { ...KARTE_PROBE, javascriptBestand: [...KARTE_PROBE.javascriptBestand, "src/lose.js"] };
  const lauf = await architektur(baumOhneOrdnerHinweise({ [KARTE]: JSON.stringify(karteMitLoserDatei), "src/lose.js": "export const LOSE = 1;\n" }));
  assert.equal(lauf.status, 1, lauf.stdout + lauf.stderr);
  assert.match(lauf.stdout, /src\/lose\.js gehört zu keinem Baustein in tools\/bausteine\.json/);
  assert.doesNotMatch(lauf.stdout + lauf.stderr, /CLAUDE\.md/, "neben dem Zuordnungsbefund darf keine CLAUDE.md verlangt werden");
});

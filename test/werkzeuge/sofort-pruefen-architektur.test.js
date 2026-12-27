import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const HOOK = join(WURZEL, ".claude/hooks/sofort-pruefen.mjs");
const PROJEKTKONFIGURATION = pathToFileURL(join(WURZEL, "eslint.config.js")).href;
const ZEITGRENZE = { timeout: 120_000 };
const VERSTOSS_EXIT = 2;
const LEER = "";
const KARTE = "tools/bausteine.json";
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

function kleinerBaum(dateien, karte) {
  const ordner = mkdtempSync(join(tmpdir(), "sofort-architektur-"));
  arbeitsbaeume.push(ordner);
  schreiben(ordner, {
    "package.json": '{"type":"module"}\n',
    "eslint.config.js": `export { default } from "${PROJEKTKONFIGURATION}";\n`,
    ".dependency-cruiser.cjs": readFileSync(join(WURZEL, ".dependency-cruiser.cjs")),
    ...(karte === undefined ? {} : { [KARTE]: JSON.stringify(karte) }),
    "test/leer.js": "export const LEER = 1;\n",
    ...dateien,
  });
  einchecken(ordner);
  return ordner;
}

function hook(ordner, pfad) {
  const eingabe = JSON.stringify({ cwd: ordner, tool_input: { file_path: join(ordner, pfad) } });
  return skriptLauf(`Hook sofort-pruefen für ${pfad}`, ["node", HOOK], { input: eingabe, env: ohneGitUmgebung() });
}

function still(lauf, name) {
  assert.equal(lauf.status, 0, `${name}: ${lauf.stderr}`);
  assert.equal(lauf.stderr, LEER, name);
  assert.equal(lauf.stdout, LEER, name);
}

const KARTE_KLEIN = {
  schichten: [["texte"], ["anrufe"]],
  bausteine: [
    { baustein: "texte", zweck: "Texte.", quellen: ["src/i18n/"], eingaenge: ["src/i18n/index.js"], nutzt: [] },
    { baustein: "anrufe", zweck: "Anrufe.", quellen: ["src/anrufe/"], eingaenge: ["src/anrufe/index.js"], nutzt: [] },
  ],
  altlast: [],
};
const KARTE_BESTAND = { ...KARTE_KLEIN, javascriptBestand: ["src/anrufe/a.js", "src/i18n/index.js", "src/i18n/intern.js", "src/store/eingang.js", "src/store/intern.js"] };
const STORE = { "src/store/eingang.js": "export const STORE = 1;\n", "src/store/intern.js": "export const INTERN = 1;\n" };
const AM_EINGANG_VORBEI = 'import { INTERN } from "../store/intern.js";\n\nexport const WERT = INTERN;\n';
const SAUBER = 'import { STORE } from "../store/eingang.js";\n\nexport const WERT = STORE;\n';
const KARTE_SPEICHER = {
  schichten: [["speicher"], ["anrufe"]],
  bausteine: [
    {
      baustein: "speicher",
      zweck: "Speicher.",
      quellen: ["src/store/"],
      eingaenge: ["src/store/eingang.js"],
      nutzt: [],
      innereien: [{ pfad: "src/store/", nurAus: ["src/store/"], weg: "Über die Speicher-Fassade src/store/eingang.js importieren." }],
    },
    { baustein: "anrufe", zweck: "Anrufe.", quellen: ["src/anrufe/"], eingaenge: ["src/anrufe/index.js"], nutzt: [] },
  ],
  altlast: [],
  javascriptBestand: ["src/anrufe/a.js", "src/store/eingang.js", "src/store/intern.js"],
};
const WEBSEITE = { ...STORE, "apps/web/wert.js": "export const WERT = 1;\n" };
const NACH_WEBSEITE = 'import { WERT } from "../../apps/web/wert.js";\n\nexport const ANZEIGE = WERT;\n';
const I18N = { ...STORE, "src/i18n/index.js": "export const TEXT = 1;\n", "src/i18n/intern.js": "export const INTERN = 1;\n" };

test("ein neuer Import an der Speicher-Fassade vorbei wird aus der Bausteinkarte mit Datei und Weg gemeldet", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...STORE, "src/anrufe/a.js": SAUBER }, KARTE_SPEICHER);
  still(await hook(ordner, "src/anrufe/a.js"), "sauber");
  writeFileSync(join(ordner, "src/anrufe/a.js"), AM_EINGANG_VORBEI);
  const lauf = await hook(ordner, "src/anrufe/a.js");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^src\/anrufe\/a\.js:1 {2}bausteinkarte {2}src\/anrufe\/a\.js → src\/store\/intern\.js: [^\n]*Innereien von speicher[^\n]*src\/store\/eingang\.js[^\n]*So geht es richtig: \S/m, "der Import an src/store/eingang.js vorbei muss als innereien-Befund der Karte gemeldet werden");
});

test("ein neuer Verstoß gegen eine bleibende Regel aus .dependency-cruiser.cjs wird mit Datei, Regel und Weg gemeldet", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...WEBSEITE, "src/anrufe/a.js": SAUBER });
  still(await hook(ordner, "src/anrufe/a.js"), "sauber");
  writeFileSync(join(ordner, "src/anrufe/a.js"), NACH_WEBSEITE);
  const lauf = await hook(ordner, "src/anrufe/a.js");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^src\/anrufe\/a\.js:1 {2}architektur {2}Neuer Verstoß src-nicht-nach-apps-web: src\/anrufe\/a\.js → apps\/web\/wert\.js\. So geht es richtig: [^\n]*\.dependency-cruiser\.cjs[^\n]*tools\/bausteine\.json/m);
});

test("ein Architekturverstoß, den schon die Basis hat, bleibt still", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...WEBSEITE, "src/anrufe/a.js": NACH_WEBSEITE });
  still(await hook(ordner, "src/anrufe/a.js"), "bekannt");
});

test("ein Verstoß einer anderen Datei wird nicht der bearbeiteten Datei angelastet", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...WEBSEITE, "src/anrufe/a.js": SAUBER, "src/anrufe/b.js": SAUBER });
  writeFileSync(join(ordner, "src/anrufe/b.js"), NACH_WEBSEITE);
  still(await hook(ordner, "src/anrufe/a.js"), "fremde Datei");
});

test("ein Import an einem Eingang des Bausteins vorbei wird aus der Bausteinkarte gemeldet", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...I18N, "src/anrufe/a.js": 'import { TEXT } from "../i18n/index.js";\n\nexport const WERT = TEXT;\n' }, KARTE_BESTAND);
  still(await hook(ordner, "src/anrufe/a.js"), "ueber den Eingang");
  writeFileSync(join(ordner, "src/anrufe/a.js"), 'import { INTERN } from "../i18n/intern.js";\n\nexport const WERT = INTERN;\n');
  const lauf = await hook(ordner, "src/anrufe/a.js");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^src\/anrufe\/a\.js:1 {2}bausteinkarte {2}src\/anrufe\/a\.js → src\/i18n\/intern\.js: [^\n]*kein Eingang von texte[^\n]*So geht es richtig: \S/m);
});

test("eine neue Datei ohne Baustein wird aus der Bausteinkarte gemeldet", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...I18N }, KARTE_KLEIN);
  schreiben(ordner, { "src/lose.js": "export const LOSE = 1;\n" });
  const lauf = await hook(ordner, "src/lose.js");
  assert.equal(lauf.status, VERSTOSS_EXIT);
  assert.match(lauf.stderr, /^src\/lose\.js:1 {2}bausteinkarte {2}[^\n]*src\/lose\.js gehört zu keinem Baustein[^\n]*So geht es richtig: \S/m);
});

test("wer tools/bausteine.json in einem Baum ohne CLAUDE.md unter src bearbeitet, bekommt keine Meldung, die CLAUDE.md nennt", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...I18N, "src/anrufe/a.js": SAUBER }, KARTE_KLEIN);
  const lauf = await hook(ordner, KARTE);
  assert.doesNotMatch(lauf.stdout + lauf.stderr, /CLAUDE\.md/, "ohne Ordner-Hinweise darf der Hook keine CLAUDE.md verlangen");
});

test("Architektur bleibt ausserhalb ihres Bereichs still", ZEITGRENZE, async () => {
  const ordner = kleinerBaum({ ...WEBSEITE, "src/anrufe/a.js": NACH_WEBSEITE, "docs/x.md": "x\n", "scripts/s.mjs": "export const S = 1;\n" });
  still(await hook(ordner, "docs/x.md"), "docs");
  still(await hook(ordner, "scripts/s.mjs"), "scripts");
});

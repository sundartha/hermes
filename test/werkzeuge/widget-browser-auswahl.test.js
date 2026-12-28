import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const RAHMEN = "test/gemeinsam/widget-im-rahmen.js";
const BROWSERDATEIEN = ["test/gemeinsam/widget-ergebnis-im-rahmen.test.js", "test/gemeinsam/widget-rahmen.test.js"];
const TESTPFAD = /test\/[\w./-]+?\.test\.[cm]?[jt]s/g;
const RELATIVER_IMPORT = /(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;
const QUELLDATEI = /\.(?:[cm]?js|ts)$/;
const LIEST_RESSOURCE = ["resources", "read"].join("/");

const BESTAND = {
  "README.md": "Probe\n",
  "src/telephony/anruf.js": "export const anruf = 1;\n",
  "src/ui/widgets/call/geruest.html": "<div>Anruf</div>\n",
  ".github/actions/chromium/fest.json": `${JSON.stringify({ version: "131.0.6778.85", sha256: "0".repeat(64) })}\n`,
  ".github/actions/chromium/action.yml": "name: Chromium\n",
  ".github/actions/ffmpeg/fest.json": `${JSON.stringify({ version: "6.0.1", sha256: "0".repeat(64) })}\n`,
  ".github/actions/ffmpeg/action.yml": "name: ffmpeg\n",
  ".github/workflows/ci.yml": "name: CI\n",
  "tools/pruefen.mjs": "export {};\n",
  "test/testbaenke-run.mjs": "export {};\n",
  "test/gemeinsam/ausgelieferte-widgets.js": `export const widgets = [{ method: "${LIEST_RESSOURCE}" }];\n`,
  [RAHMEN]: `import { existsSync } from "node:fs";

const CHROME_ENV = "CHROME_BIN";

export function findChrome() {
  const ausUmgebung = process.env.CHROME_BIN ?? process.env[CHROME_ENV];
  return ausUmgebung && existsSync(ausUmgebung) ? ausUmgebung : null;
}
`,
  "test/gemeinsam/widget-anruffolge.mjs": `import { findChrome } from "./widget-im-rahmen.js";

export function starteAnruffolge() {
  return findChrome();
}
`,
  "test/gemeinsam/widget-rahmen.test.js": `import { test } from "node:test";
import { widgets } from "./ausgelieferte-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";

const chrome = findChrome();
test("rahmen", { skip: chrome ? false : "kein Chromium gefunden (CHROME_BIN setzen)" }, () => widgets);
`,
  "test/gemeinsam/widget-ergebnis-im-rahmen.test.js": `import { test } from "node:test";
import { widgets } from "./ausgelieferte-widgets.js";
import { starteAnruffolge } from "./widget-anruffolge.mjs";

test("last", () => [widgets, starteAnruffolge()]);
`,
  "test/gemeinsam/widget-katalog.test.js": `import { test } from "node:test";
import { widgets } from "./ausgelieferte-widgets.js";

test("katalog", () => widgets);
`,
  "test/gemeinsam/hinweis.js": `export const HINWEIS = "function findChrome() und process.env.CHROME_BIN stehen nur in widget-im-rahmen.js; chrome-headless-shell kommt aus der Einrichtung";\n`,
  "test/anrufe/telefon.test.js": `import { test } from "node:test";
import { anruf } from "../../src/telephony/anruf.js";

test("telefon", () => anruf);
`,
  "test/werkzeuge/chrome-weitergabe.test.js": `import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("gibt den Browser nur an den Kindprozess weiter", () => {
  spawnSync("node", ["-e", "0"], { env: { ...process.env, CHROME_BIN: "/opt/chrome-for-testing/chrome-headless-shell" } });
});
`,
};

function gitUmgebung() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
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

function abhaengigkeitsgraph(ordner) {
  const dateien = git(ordner, "ls-files", "--cached", "--others", "--", "src", "test").split("\n").filter((pfad) => QUELLDATEI.test(pfad) && existsSync(join(ordner, pfad)));
  const module = dateien.map((source) => {
    const text = readFileSync(join(ordner, source), "utf8");
    const ziele = [...text.matchAll(RELATIVER_IMPORT)].map(([, verweis]) => posix.join(posix.dirname(source), verweis));
    return { source, dependencies: ziele.map((resolved) => ({ resolved })) };
  });
  return { modules: module, summary: { violations: [] } };
}

function attrappe(pfad, rest = "") {
  writeFileSync(pfad, `#!/bin/sh\n${rest}\nexit 0\n`);
  chmodSync(pfad, 0o755);
}

function mitProbe(ablauf) {
  const arbeit = mkdtempSync(join(tmpdir(), "widget-browser-auswahl-"));
  try {
    const ordner = join(arbeit, "probe");
    const attrappen = join(arbeit, "attrappen");
    const graphDatei = join(arbeit, "graph.json");
    mkdirSync(ordner);
    mkdirSync(attrappen);
    git(ordner, "init", "-q");
    schreibe(ordner, BESTAND);
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    for (const name of ["npm", "npx", "docker", "semgrep", "gitleaks"]) attrappe(join(attrappen, name));
    symlinkSync(process.execPath, join(attrappen, "node"));
    mkdirSync(join(ordner, "node_modules/.bin"), { recursive: true });
    attrappe(join(ordner, "node_modules/.bin/depcruise"), `/bin/cat "${graphDatei}"`);
    writeFileSync(join(ordner, ".git/info/exclude"), "node_modules\n");
    const auswahl = (aenderung = () => {}) => {
      aenderung(ordner);
      writeFileSync(graphDatei, JSON.stringify(abhaengigkeitsgraph(ordner)));
      git(ordner, "add", "-A", "--", ".");
      git(ordner, "commit", "-q", "--allow-empty", "-m", "aenderung");
      const lauf = spawnSync(process.execPath, [PRUEFEN, "widget-browser", "--basis", basis], {
        cwd: ordner,
        encoding: "utf8",
        env: { ...gitUmgebung(), GITHUB_ACTIONS: "true", PATH: `${attrappen}:${dirname(execFileSync("which", ["git"], { encoding: "utf8" }).trim())}:/usr/bin:/bin` },
      });
      const dateien = [...new Set(lauf.stdout.match(TESTPFAD) ?? [])].sort();
      return { code: lauf.status, dateien, ausgabe: `${lauf.stdout}${lauf.stderr}` };
    };
    return ablauf({ ordner, auswahl });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

function aendere(pfad, inhalt) {
  return (ordner) => schreibe(ordner, { [pfad]: inhalt ?? `${readFileSync(join(ordner, pfad), "utf8")}\n` });
}

function erwarteAlleBrowserdateien(ergebnis, anlass) {
  assert.equal(ergebnis.code, 0, `${anlass}: die Auswahl soll mit 0 enden, Ausgabe:\n${ergebnis.ausgabe}`);
  assert.deepEqual(ergebnis.dateien, BROWSERDATEIEN, `${anlass}: genau alle Widget-Browserdateien sollen laufen, Ausgabe:\n${ergebnis.ausgabe}`);
}

function erwarteRot(ergebnis, anlass, genannt) {
  assert.notEqual(ergebnis.code, 0, `${anlass}: die Auswahl soll rot enden, Ausgabe:\n${ergebnis.ausgabe}`);
  assert.ok(ergebnis.ausgabe.includes(genannt), `${anlass}: die Auswahl soll ${genannt} nennen, Ausgabe:\n${ergebnis.ausgabe}`);
}

test("Ein PR, der src/ui/widgets/call/geruest.html ändert, führt alle Widget-Browserdateien aus, einer, der nur src/telephony ändert, keine", () => {
  mitProbe(({ auswahl }) => {
    erwarteAlleBrowserdateien(auswahl(aendere("src/ui/widgets/call/geruest.html")), "call/geruest.html geändert");
  });
  mitProbe(({ auswahl }) => {
    const ergebnis = auswahl(aendere("src/telephony/anruf.js", "export const anruf = 2;\n"));
    assert.equal(ergebnis.code, 0, `Ein PR ohne Bezug zum Widget ist nicht rot, Ausgabe:\n${ergebnis.ausgabe}`);
    assert.deepEqual(ergebnis.dateien, [], `Ein PR, der nur src/telephony ändert, führt keinen Widget-Browsertest aus, Ausgabe:\n${ergebnis.ausgabe}`);
  });
});

test("Der Bestand bleibt grün: widget-im-rahmen.js, Hilfen mit importiertem findChrome, Texte mit CHROME_BIN und ein Werkzeug-Test, der CHROME_BIN nur an den Kindprozess gibt", () => {
  mitProbe(({ auswahl }) => {
    const ergebnis = auswahl(aendere("README.md"));
    assert.equal(ergebnis.code, 0, `Der Bestand soll die Auswahl nicht rot machen, Ausgabe:\n${ergebnis.ausgabe}`);
    assert.deepEqual(ergebnis.dateien, [], `Eine Änderung an README.md ist nicht widget-relevant, Ausgabe:\n${ergebnis.ausgabe}`);
  });
});

test("Ändert ein PR nur eine Datei, die Einrichtung, Auswahl oder Prüfung trägt, laufen alle Widget-Browserdateien", () => {
  const traeger = [".github/actions/chromium/fest.json", ".github/actions/chromium/action.yml", ".github/actions/ffmpeg/fest.json", ".github/actions/ffmpeg/action.yml", ".github/workflows/ci.yml", "tools/pruefen.mjs", "test/testbaenke-run.mjs"];
  for (const pfad of traeger) {
    mitProbe(({ auswahl }) => erwarteAlleBrowserdateien(auswahl(aendere(pfad)), `nur ${pfad} geändert`));
  }
});

test("Ändert ein PR eine Browserdatei, widget-im-rahmen.js oder eine Hilfsdatei, laufen alle Widget-Browserdateien", () => {
  for (const pfad of ["test/gemeinsam/widget-rahmen.test.js", RAHMEN, "test/gemeinsam/widget-anruffolge.mjs"]) {
    mitProbe(({ auswahl }) => erwarteAlleBrowserdateien(auswahl(aendere(pfad)), `nur ${pfad} geändert`));
  }
});

test("Wird widget-im-rahmen.js verschoben, ist die Auswahl rot und nennt widget-im-rahmen.js", () => {
  mitProbe(({ auswahl }) => {
    assert.equal(auswahl(aendere("README.md")).code, 0, "Vor dem Verschieben ist die Auswahl grün");
    const ergebnis = auswahl((ordner) => {
      mkdirSync(join(ordner, "test/gemeinsam/browser"));
      renameSync(join(ordner, RAHMEN), join(ordner, "test/gemeinsam/browser/widget-im-rahmen.js"));
      for (const pfad of ["test/gemeinsam/widget-rahmen.test.js", "test/gemeinsam/widget-anruffolge.mjs"]) {
        const text = readFileSync(join(ordner, pfad), "utf8");
        writeFileSync(join(ordner, pfad), text.replace("./widget-im-rahmen.js", "./browser/widget-im-rahmen.js"));
      }
    });
    erwarteRot(ergebnis, "widget-im-rahmen.js verschoben", "widget-im-rahmen.js");
  });
});

test("Lädt keine Testdatei mehr widget-im-rahmen.js, ist die Liste leer und die Auswahl rot", () => {
  mitProbe(({ auswahl }) => {
    assert.equal(auswahl(aendere("README.md")).code, 0, "Mit Browserdateien ist die Auswahl grün");
    const ergebnis = auswahl((ordner) => {
      schreibe(ordner, {
        "test/gemeinsam/widget-rahmen.test.js": `import { test } from "node:test";\n\ntest("rahmen", () => {});\n`,
        "test/gemeinsam/widget-ergebnis-im-rahmen.test.js": `import { test } from "node:test";\n\ntest("last", () => {});\n`,
      });
    });
    assert.notEqual(ergebnis.code, 0, `Eine leere Liste der Browserdateien soll die Auswahl rot machen, Ausgabe:\n${ergebnis.ausgabe}`);
    assert.notEqual(ergebnis.ausgabe.trim(), "", "Die rote Auswahl nennt den Grund");
  });
});

const EIGENE_SUCHE = [
  ["eine Hilfsdatei mit eigener Funktion findChrome", "test/gemeinsam/eigener-browser.mjs", `import { existsSync } from "node:fs";\n\nexport function findChrome() {\n  return existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : null;\n}\n`],
  ["eine Hilfsdatei mit findChrome als Pfeilfunktion", "test/gemeinsam/eigener-browser.mjs", `export const findChrome = () => "/usr/bin/google-chrome";\n`],
  ["eine Hilfsdatei, die process.env.CHROME_BIN liest", "test/gemeinsam/browser-start.mjs", `import { spawn } from "node:child_process";\n\nexport function starte() {\n  return spawn(process.env.CHROME_BIN, ["--headless"]);\n}\n`],
  ["eine Hilfsdatei, die process.env[\"CHROME_BIN\"] liest", "test/gemeinsam/browser-start.mjs", `export const browser = process.env["CHROME_BIN"];\n`],
  ["eine Hilfsdatei, die process.env['CHROME_BIN'] liest", "test/gemeinsam/browser-start.mjs", `export const browser = process.env['CHROME_BIN'];\n`],
  ["eine Hilfsdatei, die process.env[`CHROME_BIN`] liest", "test/gemeinsam/browser-start.mjs", "export const browser = process.env[`CHROME_BIN`];\n"],
  ["eine Testdatei mit eigener Kopie von findChrome", "test/gemeinsam/eigener-browser.test.js", `import { test } from "node:test";\n\nfunction findChrome() {\n  return "/usr/bin/chromium";\n}\n\ntest("eigener Browser", () => findChrome());\n`],
];

for (const [fall, pfad, inhalt] of EIGENE_SUCHE) {
  test(`Sucht ${fall} selbst einen Browser, ist die Auswahl rot und nennt die Datei`, () => {
    mitProbe(({ auswahl }) => {
      assert.equal(auswahl(aendere("README.md")).code, 0, "Ohne eigene Browsersuche ist die Auswahl grün");
      erwarteRot(auswahl(aendere(pfad, inhalt)), fall, pfad);
    });
  });
}

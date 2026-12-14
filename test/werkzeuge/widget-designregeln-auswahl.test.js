import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const RAHMEN = "test/gemeinsam/widget-im-rahmen.js";
const REGEL_HILFE = "test/gemeinsam/widget-designregeln.mjs";
const REGEL_DATEIEN = ["test/gemeinsam/widget-designregeln-rotprobe.test.js", "test/gemeinsam/widget-designregeln.test.js"];
const AELTERE_BROWSERDATEI = "test/gemeinsam/widget-rahmen.test.js";
const RELATIVER_IMPORT = /(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;
const QUELLDATEI = /\.(?:[cm]?js|ts)$/;

const BESTAND = {
  "README.md": "Probe\n",
  "tools/pruefen.mjs": "export {};\n",
  "src/telephony/alarm.js": "export const alarm = 1;\n",
  "src/config.js": `import { alarm } from "./telephony/alarm.js";\n\nexport const QUELLORDNER = alarm;\n`,
  "src/ui/hud-card-css.ts": "export const HUD_CARD_CSS = \":root{}\";\n",
  "src/ui/katalog.js": `import { QUELLORDNER } from "../config.js";\nimport { HUD_CARD_CSS } from "./hud-card-css.ts";\n\nexport const widgetHtml = () => [QUELLORDNER, HUD_CARD_CSS];\n`,
  "src/i18n/platzhalter/warte-texte.ts": "export const WARTE = \"bitte warten\";\n",
  [RAHMEN]: `import { existsSync } from "node:fs";

export function findChrome() {
  const ausUmgebung = process.env.CHROME_BIN;
  return ausUmgebung && existsSync(ausUmgebung) ? ausUmgebung : null;
}
`,
  "test/gemeinsam/ausgelieferte-widgets.js": `import { widgetHtml } from "../../src/ui/katalog.js";\n\nexport const widgets = widgetHtml();\n`,
  [AELTERE_BROWSERDATEI]: `import { test } from "node:test";
import { widgets } from "./ausgelieferte-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";

test("rahmen", () => [widgets, findChrome()]);
`,
  "test/helpers/widget-messung.js": "export const MESSUNG = 1;\n",
  [REGEL_HILFE]: `import { widgetHtml } from "../../src/ui/katalog.js";
import { MESSUNG } from "../helpers/widget-messung.js";
import { findChrome } from "./widget-im-rahmen.js";

export const regeln = () => [widgetHtml(), MESSUNG, findChrome()];
`,
  "test/gemeinsam/widget-designregeln.test.js": `import { test } from "node:test";
import { regeln } from "./widget-designregeln.mjs";

test("matrix", () => regeln());
`,
  "test/gemeinsam/widget-designregeln-rotprobe.test.js": `import { test } from "node:test";
import { regeln } from "./widget-designregeln.mjs";

test("rotprobe", () => regeln());
`,
  "test/anrufe/telefon.test.js": `import { test } from "node:test";
import { alarm } from "../../src/telephony/alarm.js";

test("telefon", () => alarm);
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
  const arbeit = mkdtempSync(join(tmpdir(), "widget-designregeln-auswahl-"));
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
    const auswahl = (aenderung = () => {}, argumente = ["--basis", basis]) => {
      aenderung(ordner);
      writeFileSync(graphDatei, JSON.stringify(abhaengigkeitsgraph(ordner)));
      git(ordner, "add", "-A", "--", ".");
      git(ordner, "commit", "-q", "--allow-empty", "-m", "aenderung");
      const lauf = spawnSync(process.execPath, [PRUEFEN, "widget-browser", ...argumente], {
        cwd: ordner,
        encoding: "utf8",
        env: { ...gitUmgebung(), GITHUB_ACTIONS: "true", PATH: `${attrappen}:${dirname(execFileSync("which", ["git"], { encoding: "utf8" }).trim())}:/usr/bin:/bin` },
      });
      const ausgabe = `${lauf.stdout}${lauf.stderr}`;
      assert.equal(lauf.status, 0, `Die Auswahl soll mit 0 enden, Ausgabe:\n${ausgabe}`);
      const { betroffen, dateien } = JSON.parse(lauf.stdout);
      return { betroffen, dateien: [...dateien].sort(), ausgabe };
    };
    return ablauf({ auswahl });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

function aendere(pfad) {
  return (ordner) => schreibe(ordner, { [pfad]: `${readFileSync(join(ordner, pfad), "utf8")}\n` });
}

const regelDateienIn = (dateien) => dateien.filter((pfad) => REGEL_DATEIEN.includes(pfad));

test("Die Auswahl mit --alle nennt die Regel-Dateien unter den Widget-Browserdateien", () => {
  mitProbe(({ auswahl }) => {
    const ergebnis = auswahl(() => {}, ["--alle"]);
    assert.deepEqual(regelDateienIn(ergebnis.dateien), REGEL_DATEIEN, `--alle soll beide Regel-Dateien nennen, Ausgabe:\n${ergebnis.ausgabe}`);
    assert.ok(ergebnis.dateien.includes(AELTERE_BROWSERDATEI), `--alle nennt weiter die älteren Widget-Browserdateien, Ausgabe:\n${ergebnis.ausgabe}`);
  });
});

test("Ändert ein PR nur eine Datei unter src außerhalb von src/ui und src/i18n, die eine Regel-Datei über Importe erreicht, laufen die Regel-Dateien nicht, die älteren Widget-Browserdateien wie heute", () => {
  for (const pfad of ["src/telephony/alarm.js", "src/config.js"]) {
    mitProbe(({ auswahl }) => {
      const ergebnis = auswahl(aendere(pfad));
      assert.deepEqual(regelDateienIn(ergebnis.dateien), [], `nur ${pfad} geändert: die Regel-Dateien laufen nur bei PRs, die das Widget betreffen, Ausgabe:\n${ergebnis.ausgabe}`);
      assert.deepEqual(ergebnis.dateien, [AELTERE_BROWSERDATEI], `nur ${pfad} geändert: die ältere Widget-Browserdatei wird erreicht und läuft wie heute, Ausgabe:\n${ergebnis.ausgabe}`);
      assert.equal(ergebnis.betroffen, true, `nur ${pfad} geändert: die ältere Widget-Browserdatei macht die Auswahl betroffen, Ausgabe:\n${ergebnis.ausgabe}`);
    });
  }
});

test("Ändert ein PR eine Widget-Quelle, einen Träger, widget-im-rahmen.js, eine Regel-Datei oder eine von ihr geladene Hilfe, laufen alle Regel-Dateien", () => {
  const widgetBezug = [
    "src/ui/hud-card-css.ts",
    "src/i18n/platzhalter/warte-texte.ts",
    "tools/pruefen.mjs",
    RAHMEN,
    "test/gemeinsam/widget-designregeln.test.js",
    REGEL_HILFE,
    "test/helpers/widget-messung.js",
  ];
  for (const pfad of widgetBezug) {
    mitProbe(({ auswahl }) => {
      const ergebnis = auswahl(aendere(pfad));
      assert.equal(ergebnis.betroffen, true, `nur ${pfad} geändert: das betrifft das Widget, Ausgabe:\n${ergebnis.ausgabe}`);
      assert.deepEqual(regelDateienIn(ergebnis.dateien), REGEL_DATEIEN, `nur ${pfad} geändert: alle Regel-Dateien sollen laufen, Ausgabe:\n${ergebnis.ausgabe}`);
    });
  }
});

test("Ändert ein PR nur README.md, ist die Auswahl nicht betroffen und leer", () => {
  mitProbe(({ auswahl }) => {
    const ergebnis = auswahl(aendere("README.md"));
    assert.equal(ergebnis.betroffen, false, `README.md betrifft kein Widget, Ausgabe:\n${ergebnis.ausgabe}`);
    assert.deepEqual(ergebnis.dateien, [], `README.md wählt keine Widget-Browserdatei, Ausgabe:\n${ergebnis.ausgabe}`);
  });
});

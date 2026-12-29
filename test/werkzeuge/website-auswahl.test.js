import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { websiteAuswahl } from "../../tools/website-auswahl.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { schreibeDateien } from "../helpers/workflow-aufruf.js";
import { runnerUmgebung } from "../helpers/workflow-ausdruck.js";

const WERKZEUG = resolve(import.meta.dirname, "../../tools/website-auswahl.mjs");
const LEER = "export {};\n";

const BESTAND = {
  "package.json": "{}\n",
  "package-lock.json": "{}\n",
  "tsconfig.json": "{}\n",
  "render.yaml": "services: []\n",
  ".github/actions/chromium/action.yml": "name: Chromium\n",
  "docs/mcp-registry/server.json": "{}\n",
  "docs/notiz.md": "Notiz\n",
  "apps/web/astro.config.mjs": 'export default { allow: [".", "../../src/ui"] };\n',
  "apps/web/src/pages/index.astro": `---
import { verbinde } from "../../../../src/utils/verbinden.ts";
import quelltext from "../../../../src/i18n/texte.ts?raw";
import { karte } from "../../../../src/ui/karte.ts";
import { linie } from "../../../../src/grafik/linie.ts";
import "../styles/seite.css";
---
<p>{verbinde(karte, linie, quelltext)}</p>
`,
  "apps/web/src/styles/seite.css": '@import "../../../../src/stil/grund.css";\n',
  "apps/web/test/seite.test.js": `import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uhr } from "../../../test/helpers/uhr.js";

const WEB_ROOT = join(import.meta.dirname, "..");
const ROOT = join(WEB_ROOT, "../..");
const KOPIERT = ["tsconfig.json", "src/grafik"];
const OBERSTER_ORDNER = "src";

readFileSync(new URL("../../../render.yaml", import.meta.url), "utf8");
readFileSync(join(WEB_ROOT, "../../docs/mcp-registry/server.json"), "utf8");
uhr(KOPIERT.map((pfad) => join(ROOT, pfad)), OBERSTER_ORDNER);
`,
  "src/utils/verbinden.ts": `import type { Kunde } from "../store/kunde.ts";
import { trenner } from '../begriffe/trenner.ts';

export const verbinde = (...teile: Kunde[]) => teile.join(trenner);
`,
  "src/begriffe/trenner.ts": 'export const trenner = " ";\n',
  "src/store/kunde.ts": "export type Kunde = string;\n",
  "src/i18n/texte.ts": 'export const text = "Hallo";\n',
  "src/stil/grund.css": "p { margin: 0; }\n",
  "src/ui/karte.ts": 'export { farbe as karte } from "../begriffe/farbe.ts";\n',
  "src/ui/nur-im-ordner.ts": 'export { kosten } from "../billing/kosten.ts";\n',
  "src/begriffe/farbe.ts": 'export const farbe = "blau";\n',
  "src/grafik/linie.ts": 'export { breite as linie } from "../begriffe/breite.ts";\n',
  "src/begriffe/breite.ts": "export const breite = 1;\n",
  "src/billing/kosten.ts": "export const kosten = 1;\n",
  "src/billing/rechnung.ts": 'export { kosten } from "./kosten.ts";\n',
  "test/testbaenke-run.mjs": `import "../tools/sperre.mjs";

export const WERKZEUGTESTS = new URL("../test/werkzeuge/", import.meta.url);
`,
  "test/helpers/uhr.js": LEER,
  "test/billing/rechnung.test.js": 'import "../../src/billing/rechnung.ts";\n',
  "test/werkzeuge/sperre.test.js": 'import "../../tools/sperre.mjs";\n',
  "tools/sperre.mjs": LEER,
  "tools/website-auswahl.mjs": LEER,
};

function betroffenNach({ geaendert = [], neu = [], geloescht = [] }) {
  const dateien = { ...BESTAND, ...Object.fromEntries(neu.map((pfad) => [pfad, LEER])) };
  for (const pfad of geloescht) delete dateien[pfad];
  const lies = (pfad) => {
    assert.ok(Object.hasOwn(dateien, pfad), `Die Auswahl liest ${pfad}, die Datei gibt es nicht`);
    return dateien[pfad];
  };
  const geaenderte = [...geaendert, ...neu, ...geloescht];
  return websiteAuswahl({ pfade: Object.keys(dateien), lies, geaenderte }).betroffen;
}

for (const [anlass, aenderung] of [
  ["eine Seite unter apps/web/", { geaendert: ["apps/web/src/pages/index.astro"] }],
  ["eine neue Datei unter apps/web/", { neu: ["apps/web/public/neu.txt"] }],
  ["package.json", { geaendert: ["package.json"] }],
  ["package-lock.json", { geaendert: ["package-lock.json"] }],
  ["eine Datei unter .github/", { geaendert: [".github/actions/chromium/action.yml"] }],
  ["eine Datei unter src/, die eine Seite importiert", { geaendert: ["src/utils/verbinden.ts"] }],
  ["eine Datei unter src/, die eine Seite mit ?raw als Text lädt", { geaendert: ["src/i18n/texte.ts"] }],
  ["eine Datei unter src/, die die Website nur über eine andere importiert", { geaendert: ["src/begriffe/trenner.ts"] }],
  ["ein Stylesheet unter src/, das ein Stylesheet der Website lädt", { geaendert: ["src/stil/grund.css"] }],
  ["eine Hilfe unter test/, die ein Website-Test importiert", { geaendert: ["test/helpers/uhr.js"] }],
  ["render.yaml, das ein Website-Test nur liest", { geaendert: ["render.yaml"] }],
  ["ein Dokument, das ein Website-Test nur liest", { geaendert: ["docs/mcp-registry/server.json"] }],
  ["eine Datei in der Wurzel, die ein Website-Test kopiert", { geaendert: ["tsconfig.json"] }],
  ["eine neue Datei in einem Ordner, den die Website als Ganzes nennt", { neu: ["src/ui/neu.ts"] }],
  ["eine gelöschte Datei in einem Ordner, den die Website als Ganzes nennt", { geloescht: ["src/ui/nur-im-ordner.ts"] }],
  ["ein Import einer Datei, deren Ordner die Website schon vor dem Import nennt", { geaendert: ["src/begriffe/farbe.ts"] }],
  ["ein Import einer Datei, deren Ordner die Website erst nach dem Import nennt", { geaendert: ["src/begriffe/breite.ts"] }],
  ["eine gelöschte Datei, auf die die Website noch verweist", { geloescht: ["src/begriffe/trenner.ts"] }],
  ["der Testlauf, der die Website-Tests startet", { geaendert: ["test/testbaenke-run.mjs"] }],
  ["ein Werkzeug, das dieser Testlauf lädt", { geaendert: ["tools/sperre.mjs"] }],
  ["die Auswahl selbst", { geaendert: ["tools/website-auswahl.mjs"] }],
  ["neben einer fremden Datei auch eine der Website", { geaendert: ["docs/notiz.md", "render.yaml"] }],
]) {
  test(`Website-Auswahl: Die Website-Tests laufen, denn geändert ist ${anlass}`, () => {
    assert.equal(betroffenNach(aenderung), true, `Geändert: ${JSON.stringify(aenderung)}`);
  });
}

for (const [anlass, aenderung] of [
  ["eine Datei unter src/, die die Website nicht nennt", { geaendert: ["src/billing/rechnung.ts"] }],
  ["eine neue Datei unter src/, die niemand nennt", { neu: ["src/billing/neu.ts"] }],
  ["eine Datei, die nur eine von der Website nie geladene Datei importiert", { geaendert: ["src/billing/kosten.ts"] }],
  ["eine Datei, aus der die Website nur einen Typ nimmt", { geaendert: ["src/store/kunde.ts"] }],
  ["ein Text unter docs/", { geaendert: ["docs/notiz.md"] }],
  ["ein Test unter test/", { geaendert: ["test/billing/rechnung.test.js"] }],
  ["ein Test in einem Ordner, den nur der Testlauf nennt", { geaendert: ["test/werkzeuge/sperre.test.js"] }],
  ["gar nichts", {}],
]) {
  test(`Website-Auswahl: Die Website-Tests werden übersprungen, denn geändert ist nur ${anlass}`, () => {
    assert.equal(betroffenNach(aenderung), false, `Geändert: ${JSON.stringify(aenderung)}`);
  });
}

function git(ordner, ...argumente) {
  const befehl = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente];
  return execFileSync("git", befehl, { cwd: ordner, env: runnerUmgebung(), encoding: "utf8" });
}

function alleSpeichern(ordner) {
  git(ordner, "add", "-A");
  git(ordner, "commit", "-q", "-m", "Stand");
}

async function aufrufNach(t, aenderung, basis = "HEAD^1") {
  const ordner = mkdtempSync(join(tmpdir(), "website-auswahl-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  git(ordner, "init", "-q");
  schreibeDateien(ordner, BESTAND);
  alleSpeichern(ordner);
  aenderung(ordner);
  alleSpeichern(ordner);
  const befehl = [process.execPath, WERKZEUG, "--basis", basis];
  return skriptLauf("website-auswahl.mjs", befehl, { cwd: ordner, env: runnerUmgebung() });
}

function verschiebe(von, nach) {
  return (ordner) => {
    mkdirSync(dirname(join(ordner, nach)), { recursive: true });
    renameSync(join(ordner, von), join(ordner, nach));
  };
}

const loesche = (pfad) => (ordner) => rmSync(join(ordner, pfad));
const aendereNotiz = (ordner) => schreibeDateien(ordner, { "docs/notiz.md": "Neue Notiz\n" });

for (const { name, aenderung, betroffen } of [
  { name: "Löscht ein Commit eine Datei, auf die die Website noch verweist, meldet der Aufruf betroffen", aenderung: loesche("src/i18n/texte.ts"), betroffen: true },
  { name: "Benennt ein Commit eine Datei um, auf die die Website noch verweist, meldet der Aufruf betroffen", aenderung: verschiebe("src/i18n/texte.ts", "src/billing/texte.ts"), betroffen: true },
  { name: "Ändert ein Commit nur einen Text unter docs/, meldet der Aufruf nicht betroffen", aenderung: aendereNotiz, betroffen: false },
]) {
  test(`Website-Auswahl: ${name}`, async (t) => {
    const { status, stdout, ausgabe } = await aufrufNach(t, aenderung);
    assert.equal(status, 0, `Der Aufruf endet mit 0:\n${ausgabe}`);
    assert.equal(JSON.parse(stdout).betroffen, betroffen, ausgabe);
  });
}

test("Website-Auswahl: Kennt Git die Basis des Vergleichs nicht, scheitert der Aufruf und nennt kein Ergebnis", async (t) => {
  const { status, stdout, ausgabe } = await aufrufNach(t, aendereNotiz, "gibt-es-nicht");
  assert.notEqual(status, 0, `Der Aufruf endet nicht mit 0:\n${ausgabe}`);
  assert.equal(stdout, "", "Ein Ergebnis ohne Vergleich könnte die Website-Tests still überspringen");
});

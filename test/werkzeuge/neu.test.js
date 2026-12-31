import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

import { bausteinPruefung, karteAus, srcImporte } from "../../tools/bausteine.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const NEU = join(WURZEL, "tools/neu.mjs");
const KARTE = "tools/bausteine.json";
const ALTE_ROUTE = "src/routes/intern-anrufpause.js";
const ROUTE = "src/routes/intern-anrufpause.ts";
const FACHDATEI = "src/billing/probe-abruf.ts";
const TEST = "test/rueckfrage/probe-test.test.js";
const FESTE_FACHLOGIK = {
  rueckfrage: ["^src/consult/question\\.[jt]s$"],
  anrufe: ["^src/anrufe/anruf-fristen\\.[jt]s$"],
};
const ALLE = [ROUTE, FACHDATEI, TEST];
const EXIT_OK = 0;
const EXIT_FEHLER = 1;
const KOPIERT = ["src", "tools", "eslint.config.js", "eslint-meldungen.json", "eslint-suppressions.json", ".dependency-cruiser.cjs", "package.json", "tsconfig.json"];
const ordner = [];
let wurzel;

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

function lauf(befehl, argumente, cwd) {
  return spawnSync(befehl, argumente, { cwd, encoding: "utf8", env: { ...process.env, NODE_ENV: "test" }, maxBuffer: 268_435_456 });
}

function neu(root, ...argumente) {
  return lauf(process.execPath, [NEU, "--wurzel", root, ...argumente], root);
}

function wegwerfWurzel() {
  const root = mkdtempSync(join(tmpdir(), "neu-"));
  ordner.push(root);
  for (const eintrag of KOPIERT) cpSync(join(WURZEL, eintrag), join(root, eintrag), { recursive: true });
  symlinkSync(join(WURZEL, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "test"));
  rmSync(join(root, ALTE_ROUTE));
  const karte = JSON.parse(readFileSync(join(root, KARTE), "utf8"));
  for (const baustein of karte.bausteine) {
    for (const schluessel of ["quellen", "eingaenge"]) {
      if (Array.isArray(baustein[schluessel])) baustein[schluessel] = baustein[schluessel].filter((pfad) => pfad !== ALTE_ROUTE);
    }
  }
  karte.testEingaenge = [];
  for (const baustein of karte.bausteine) baustein.fachlogik = FESTE_FACHLOGIK[baustein.baustein] ?? [];
  writeFileSync(join(root, KARTE), JSON.stringify(karte, undefined, 2));
  return root;
}

function inhalt(root, datei) {
  return readFileSync(join(root, datei), "utf8");
}

before(() => {
  wurzel = wegwerfWurzel();
  for (const argumente of [["route", "betrieb", "intern-anrufpause"], ["fachdatei", "abrechnung", "probe-abruf"], ["test", "rueckfrage", "probe-test"]]) {
    const ergebnis = neu(wurzel, ...argumente);
    assert.equal(ergebnis.status, EXIT_OK, ergebnis.stderr);
  }
});

test("die Art route erzeugt die Router-Form mit webAuthMw und ohne Öffentlich-Eintrag", () => {
  const text = inhalt(wurzel, ROUTE);
  assert.match(text, /export function makeInternAnrufpauseRoutes\(\{ webAuthMw \}: \{ webAuthMw: RequestHandler \}\): Router \{/);
  assert.match(text, /router\.post\(INTERN_ANRUFPAUSE_PATH, webAuthMw,/);
  assert.doesNotMatch(inhalt(wurzel, "src/kundenkonto/route-policy.js"), /api\/intern-anrufpause/);
});

test("die Datei der Art route steht in der Bausteinkarte unter quellen von betrieb, nicht unter eingaenge", () => {
  const betrieb = JSON.parse(inhalt(wurzel, KARTE)).bausteine.find(({ baustein }) => baustein === "betrieb");
  assert.ok(betrieb.quellen.includes(ROUTE));
  assert.ok(!betrieb.eingaenge.includes(ROUTE), "eine Route ist kein Eingang: andere Bereiche dürfen sie nicht importieren");
});

test("die Datei in einem Ordner des Bausteins braucht keinen Kartenzusatz", () => {
  const karte = JSON.parse(inhalt(wurzel, KARTE));
  const abrechnung = karte.bausteine.find(({ baustein }) => baustein === "abrechnung");
  assert.ok(!abrechnung.quellen.includes(FACHDATEI));
});

test("alle erzeugten Dateien bestehen ESLint mit der Konfiguration des Projekts", () => {
  const ergebnis = lauf(join(WURZEL, "node_modules/.bin/eslint"), ALLE, wurzel);
  assert.equal(ergebnis.status, EXIT_OK, ergebnis.stdout + ergebnis.stderr);
});

test("alle erzeugten Dateien bestehen die Abhängigkeitsregeln und die Bausteinkarte", () => {
  const ergebnis = lauf(join(WURZEL, "node_modules/.bin/depcruise"), [...ALLE, "--config", ".dependency-cruiser.cjs", "--output-type", "json"], wurzel);
  const graph = JSON.parse(ergebnis.stdout);
  assert.deepEqual(graph.summary.violations, []);
  const befunde = bausteinPruefung(karteAus(JSON.parse(inhalt(wurzel, KARTE))), {
    dateien: [ROUTE, FACHDATEI],
    importe: srcImporte(graph.modules),
  });
  assert.deepEqual([befunde.zuordnung, befunde.eingaenge, befunde.richtung], [[], [], []]);
});

test("der erzeugte Test läuft grün", () => {
  const ergebnis = lauf(process.execPath, [TEST], wurzel);
  assert.equal(ergebnis.status, EXIT_OK, ergebnis.stdout + ergebnis.stderr);
});

test("keine Bestandsliste und keine Unterdrückung nennt einen neuen Pfad", () => {
  const listen = [...readdirSync(join(wurzel, "tools/basis")).map((datei) => `tools/basis/${datei}`), "eslint-suppressions.json"];
  for (const liste of listen) {
    for (const pfad of [FACHDATEI, TEST]) assert.ok(!inhalt(wurzel, liste).includes(pfad), `${liste} nennt ${pfad}`);
  }
});

test("unbekannte Art, unbekannter Baustein oder Bereich, ungültiger Name und vorhandene Datei brechen ab, ohne zu schreiben", () => {
  const root = wegwerfWurzel();
  const dateien = () => ["src", "test"].flatMap((oben) => readdirSync(join(root, oben), { recursive: true }).sort());
  const vorher = { karte: inhalt(root, KARTE), dateien: dateien() };
  const faelle = [
    [["modul", "abrechnung", "x-y"], /Aufruf: npm run neu/],
    [["fachdatei", "gibtsnicht", "x-y"], /Unbekannter Baustein gibtsnicht/],
    [["test", "gibtsnicht", "x-y"], /Unbekannter Bereich gibtsnicht/],
    [["fachdatei", "abrechnung", "GrossName"], /muss klein geschrieben/],
    [["route", "betrieb", "intern-status"], /gibt es schon/],
    [["fachdatei", "start", "x-y"], /keinen Ordner/],
  ];
  for (const [argumente, meldung] of faelle) {
    const ergebnis = neu(root, ...argumente);
    assert.equal(ergebnis.status, EXIT_FEHLER, argumente.join(" "));
    assert.match(ergebnis.stderr, meldung);
  }
  assert.deepEqual({ karte: inhalt(root, KARTE), dateien: dateien() }, vorher);
});

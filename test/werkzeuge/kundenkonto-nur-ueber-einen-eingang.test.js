import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { KARTE, echteKarte, fachlogikMuster, testZugangsMuster } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const KUNDENKONTO = "kundenkonto";
const ABRECHNUNG = "abrechnung";
const START = "start";
const EINGANG = "src/kundenkonto/eingang.ts";
const MCP_ROUTE = "src/mcp/routen/mcp.js";
const ANMELDUNG = "src/kundenkonto/auth.js";
const FRUEHERE_BAUSTEINE = ["anmeldung", "selbstbedienung"];
const ALTLAST = ["basis → konfiguration", "basis → sperrdaten", "posteingang → anrufe"];
const BEREICH = [
  ANMELDUNG,
  "src/kundenkonto/web-auth.js",
  "src/route-policy.js",
  "src/kundenkonto/request-tenant.js",
  "src/kundenkonto/workos-management.js",
  "src/kundenkonto/orphan-account-reconcile.js",
  "src/kundenkonto/portal-pool.js",
  "src/kundenkonto/session-aufbewahrung.ts",
  "src/kundenkonto/routen/self-service-routes.js",
  "src/kundenkonto/self-service.js",
  "src/kundenkonto/portal-paths.js",
  "src/kundenkonto/cookie-consent-log.js",
  "src/kundenkonto/onboard-guard.js",
  "src/kundenkonto/geo/resolve.ts",
  "src/kundenkonto/routen/api-onboard.js",
  "src/routes/_validation.ts",
];
const ROUTEN = ["src/kundenkonto/routen/self-service-routes.js", "src/kundenkonto/routen/api-onboard.js"];
const TESTORDNER = ["anmeldung", "website-onboarding"];
const QUELLTEXT = /\.(?:[cm]?js|ts)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`](\.[^"'`?]+)/g;
const TEST_IMPORT = /from "\.\.\/\.\.\/(src\/[^"]+)"/;
const GROSSE_AUSGABE = 268_435_456;

const roh = echteKarte();
const karte = karteAus(roh);
const kundenkonto = roh.bausteine.find((eintrag) => eintrag.baustein === KUNDENKONTO);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;
const imBereich = (pfad) => BEREICH.includes(pfad) || bausteinVon(pfad) === KUNDENKONTO;

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

function importZiele(datei) {
  const text = readFileSync(join(WURZEL, datei), "utf8");
  return [...text.matchAll(IMPORT)].map(([, angabe]) => normalize(join(dirname(datei), angabe)));
}

function quelltexte(...ordner) {
  const ausgabe = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ...ordner], { cwd: WURZEL, encoding: "utf8" });
  return ausgabe.split("\n").filter((datei) => QUELLTEXT.test(datei) && existsSync(join(WURZEL, datei)));
}

function importeAmEingangVorbei() {
  const fremde = quelltexte("src", "scripts").filter((datei) => !imBereich(datei) && bausteinVon(datei) !== START);
  return fremde.flatMap((datei) => {
    const vorbei = importZiele(datei).filter((nach) => nach !== EINGANG && imBereich(nach));
    return vorbei.map((nach) => `${datei} → ${nach}`);
  });
}

function testImporteInnererDateien() {
  const erlaubt = [...testZugangsMuster(roh), ...fachlogikMuster(roh, KUNDENKONTO)];
  const innere = (pfad) => imBereich(pfad) && !erlaubt.some((muster) => muster.test(pfad));
  return quelltexte("test").flatMap((datei) => importZiele(datei).filter(innere).map((nach) => `${datei} → ${nach}`));
}

function kettenAbEingang() {
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), [EINGANG, "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  const nachbarn = new Map(JSON.parse(lauf.stdout).modules.map(({ source, dependencies }) => [
    source,
    dependencies.filter(({ dependencyTypes }) => !dependencyTypes.includes("type-only")).map(({ resolved }) => resolved),
  ]));
  const ketten = new Map([[EINGANG, EINGANG]]);
  for (const [datei, kette] of ketten) {
    for (const nach of nachbarn.get(datei) ?? []) if (!ketten.has(nach)) ketten.set(nach, `${kette} → ${nach}`);
  }
  return ketten;
}

test("Kundenkonto-Eingang: der Baustein kundenkonto hat in der echten Karte genau den einen Eingang src/kundenkonto/eingang.ts und nutzt nur die Abrechnung", () => {
  assert.ok(kundenkonto, `${KARTE} führt keinen Baustein ${KUNDENKONTO}`);
  assert.deepEqual(kundenkonto.eingaenge, [EINGANG]);
  assert.deepEqual(kundenkonto.nutzt, [ABRECHNUNG]);
});

test("Kundenkonto-Eingang: die Dateien des Kundenkontos liegen beieinander, die Karte nennt als Quellen nur src/kundenkonto/ und die zwei Dateien, die liegen bleiben", () => {
  assert.deepEqual(kundenkonto.quellen, ["src/kundenkonto/", "src/route-policy.js", "src/routes/_validation.ts"]);
});

test("Kundenkonto-Eingang: Anmeldung und Selbstbedienung sind keine eigenen Bausteine mehr, ihre Dateien gehören zu kundenkonto", () => {
  const namen = [...roh.bausteine.map(({ baustein }) => baustein), ...roh.schichten.flat()];
  assert.deepEqual(namen.filter((name) => FRUEHERE_BAUSTEINE.includes(name)), [], `${KARTE} nennt noch einen früheren Baustein`);
  const fremd = [EINGANG, ...BEREICH].filter((pfad) => bausteinVon(pfad) !== KUNDENKONTO).map((pfad) => `${pfad} gehört zu ${bausteinVon(pfad)}`);
  assert.deepEqual(fremd, [], "diese Dateien gehören nicht zu kundenkonto");
});

test("Kundenkonto-Eingang: die Altlast der Karte enthält kein Paar über basis → konfiguration, basis → sperrdaten und posteingang → anrufe hinaus", () => {
  const neu = roh.altlast.map(({ von, nach }) => `${von} → ${nach}`).filter((paar) => !ALTLAST.includes(paar));
  assert.deepEqual(neu, []);
});

test("Kundenkonto-Eingang: importiert die MCP-Route src/kundenkonto/auth.js direkt, meldet die Prüfung genau einen Befund „ist kein Eingang von kundenkonto“", () => {
  const zeilen = importBefunde(MCP_ROUTE, ANMELDUNG);
  assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
  assert.match(zeilen[0], /ist kein Eingang von kundenkonto/);
});

test("Kundenkonto-Eingang: importiert die MCP-Route den Eingang, meldet die Prüfung nichts", () => {
  assert.equal(bausteinVon(EINGANG), KUNDENKONTO, `${EINGANG} gehört nicht zu ${KUNDENKONTO}, die Prüfung sähe den Import gar nicht`);
  assert.deepEqual(importBefunde(MCP_ROUTE, EINGANG), []);
});

test("Kundenkonto-Eingang: Tests dürfen den Eingang importieren", () => {
  assert.ok(testZugangsMuster(roh).some((muster) => muster.test(EINGANG)), `testEingaenge in ${KARTE} nennt ${EINGANG} nicht`);
});

test("Kundenkonto-Eingang: kein Code in src/ und scripts/ außerhalb von kundenkonto und start importiert am Eingang vorbei", () => {
  assert.deepEqual(importeAmEingangVorbei(), [], `diese Importe müssen über ${EINGANG} laufen`);
});

test("Kundenkonto-Eingang: kein Test importiert eine innere Datei von kundenkonto, die weder Test-Zugang noch Fachlogik ist", () => {
  assert.deepEqual(testImporteInnererDateien(), [], `diese Tests müssen über ${EINGANG} oder einen anderen Eintrag aus testEingaenge in ${KARTE} laufen`);
});

test("Kundenkonto-Eingang: der Eingang lädt weder eine Datei der Abrechnung noch Routen, auch nicht über Umwege", () => {
  assert.ok(existsSync(join(WURZEL, EINGANG)), `${EINGANG} fehlt`);
  const ketten = kettenAbEingang();
  assert.ok(ketten.has(ANMELDUNG), `die Hülle des Eingangs enthält ${ANMELDUNG} nicht, der Test prüfte sonst nichts`);
  const verboten = [...ketten].filter(([datei]) => bausteinVon(datei) === ABRECHNUNG || ROUTEN.includes(datei)).map(([, kette]) => kette);
  assert.deepEqual(verboten, []);
});

for (const ordner of TESTORDNER) {
  test(`Kundenkonto-Eingang: npm run neu -- test ${ordner} x legt einen Test an, der einen erlaubten Test-Zugang des Bereichs importiert`, (t) => {
    const wurzel = mkdtempSync(join(tmpdir(), "neu-kundenkonto-"));
    t.after(() => rmSync(wurzel, { recursive: true, force: true }));
    mkdirSync(join(wurzel, dirname(KARTE)));
    copyFileSync(join(WURZEL, KARTE), join(wurzel, KARTE));
    symlinkSync(join(WURZEL, "src"), join(wurzel, "src"));
    const lauf = spawnSync(process.execPath, [join(WURZEL, "tools/neu.mjs"), "--wurzel", wurzel, "test", ordner, "x"], { cwd: wurzel, encoding: "utf8" });
    assert.equal(lauf.status, 0, lauf.stderr);
    const [, importiert] = TEST_IMPORT.exec(readFileSync(join(wurzel, `test/${ordner}/x.test.js`), "utf8")) ?? [];
    assert.ok(imBereich(importiert), `der neue Test importiert ${importiert}, das gehört nicht zu ${KUNDENKONTO}`);
  });
}

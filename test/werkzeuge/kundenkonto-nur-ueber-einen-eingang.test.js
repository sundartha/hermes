import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte, testZugangsMuster } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const KUNDENKONTO = "kundenkonto";
const ABRECHNUNG = "abrechnung";
const START = "start";
const EINGANG = "src/kundenkonto/eingang.ts";
const FRUEHERE_BAUSTEINE = ["anmeldung", "selbstbedienung"];
const MCP_NUTZER = "src/mcp-no-tenant.js";
const INNERE_DATEIEN = ["src/auth.js", "src/self-service.js"];
const NAMEN_FUER_MCP = ["makeMcpAuth", "OAUTH_SCOPES", "oauthBearerChallenge", "ANON_IDENTITY", "TENANT_REJECT"];
const NAMEN_FUER_SKRIPTE = ["makeAccounts", "createPortalRunner", "makeWorkosManagement", "reconcileOrphanAccounts"];
const BAUT_ROUTEN = /^(?:make|mount)\w*Routes$|^register/;
const NICHT_BEIM_LADEN = new Set(["type-only", "dynamic-import"]);
const GROSSE_AUSGABE = 268_435_456;
const KIND_FRIST_MS = 120_000;
const EXIT_OK = 0;

const roh = echteKarte();
const karte = karteAus(roh);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;
const wegwerfOrdner = [];

after(() => {
  for (const ordner of wegwerfOrdner) rmSync(ordner, { recursive: true, force: true });
});

function befunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

let graph;

function importGraph() {
  if (graph !== undefined) return graph;
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    ["src", "scripts", "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  graph = JSON.parse(ausgabe).modules;
  return graph;
}

function kettenZurAbrechnung() {
  const beimLaden = new Map(
    importGraph().map(({ source, dependencies }) => [
      source,
      dependencies.filter(({ dependencyTypes }) => !dependencyTypes.some((art) => NICHT_BEIM_LADEN.has(art))).map(({ resolved }) => resolved),
    ]),
  );
  assert.ok(beimLaden.has(EINGANG), `${EINGANG} fehlt`);
  const gesehen = new Set([EINGANG]);
  const offen = [[EINGANG]];
  const treffer = [];
  while (offen.length > 0) {
    const kette = offen.shift();
    for (const nach of beimLaden.get(kette.at(-1)) ?? []) {
      if (gesehen.has(nach)) continue;
      gesehen.add(nach);
      if (bausteinVon(nach) === ABRECHNUNG) treffer.push([...kette, nach].join(" -> "));
      else offen.push([...kette, nach]);
    }
  }
  return treffer;
}

test("Kundenkonto-Eingang: Anmeldung und Selbstbedienung sind ein Baustein mit dem einen Eingang src/kundenkonto/eingang.ts", () => {
  const namen = roh.bausteine.map(({ baustein }) => baustein);
  assert.deepEqual(namen.filter((name) => FRUEHERE_BAUSTEINE.includes(name)), [], "die zwei früheren Bausteine gibt es nicht mehr");
  const kundenkonto = roh.bausteine.find(({ baustein }) => baustein === KUNDENKONTO);
  assert.deepEqual(kundenkonto?.eingaenge, [EINGANG], `der Baustein ${KUNDENKONTO} hat genau einen Eingang`);
  assert.equal(bausteinVon(EINGANG), KUNDENKONTO, `${EINGANG} gehört selbst zu ${KUNDENKONTO}`);
});

for (const nach of INNERE_DATEIEN) {
  test(`Kundenkonto-Eingang: importiert eine MCP-Datei ${nach} direkt, meldet die Prüfung genau einen Befund „ist kein Eingang von kundenkonto“`, () => {
    const zeilen = befunde(MCP_NUTZER, nach);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.match(zeilen[0], /ist kein Eingang von kundenkonto/);
  });
}

test("Kundenkonto-Eingang: importiert eine MCP-Datei den Eingang, gibt es keinen Befund", () => {
  assert.equal(bausteinVon(EINGANG), KUNDENKONTO, `${EINGANG} gehört zu ${KUNDENKONTO}, sonst prüft dieser Test nichts`);
  assert.deepEqual(befunde(MCP_NUTZER, EINGANG), []);
});

test("Kundenkonto-Eingang: Tests dürfen den Eingang importieren", () => {
  assert.ok(testZugangsMuster(roh).some((muster) => muster.test(EINGANG)), `testEingaenge in tools/bausteine.json öffnet ${EINGANG}`);
});

test("Kundenkonto-Eingang: unter src/ und scripts/ importiert von außen niemand am Eingang vorbei, nur start setzt die Teile zusammen", () => {
  const vonAussen = importGraph()
    .filter(({ source }) => !source.startsWith("test/") && ![KUNDENKONTO, START].includes(bausteinVon(source)))
    .flatMap(({ source, dependencies }) => dependencies.map(({ resolved }) => ({ von: source, nach: resolved })))
    .filter(({ nach }) => bausteinVon(nach) === KUNDENKONTO);
  assert.ok(vonAussen.some(({ nach }) => nach === EINGANG), `niemand importiert ${EINGANG}, dann prüft dieser Test nichts`);
  const vorbei = vonAussen.filter(({ nach }) => nach !== EINGANG).map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `wer etwas aus dem Kundenkonto braucht, importiert ${EINGANG}`);
});

test("Kundenkonto-Eingang: der Eingang stellt bereit, was MCP und die Betriebsskripte brauchen, aber keine Routen", async () => {
  const eingang = await import("../../src/kundenkonto/eingang.ts");
  const fehlen = [...NAMEN_FUER_MCP, ...NAMEN_FUER_SKRIPTE].filter((name) => eingang[name] === undefined);
  assert.deepEqual(fehlen, [], `${EINGANG} stellt diese Namen nicht bereit`);
  assert.deepEqual(Object.keys(eingang).filter((name) => BAUT_ROUTEN.test(name)), [], "Routen bindet nur start ein");
});

test("Kundenkonto-Eingang: wer den Eingang lädt, lädt die Abrechnung nicht mit", () => {
  assert.deepEqual(kettenZurAbrechnung(), []);
});

function wegwerfKopie() {
  const kopie = mkdtempSync(join(tmpdir(), "neu-kundenkonto-"));
  wegwerfOrdner.push(kopie);
  for (const eintrag of ["src", "tools", "package.json"]) cpSync(join(WURZEL, eintrag), join(kopie, eintrag), { recursive: true });
  symlinkSync(join(WURZEL, "node_modules"), join(kopie, "node_modules"));
  mkdirSync(join(kopie, "test"));
  return kopie;
}

for (const ordner of ["anmeldung", "website-onboarding", KUNDENKONTO]) {
  test(`Kundenkonto-Eingang: npm run neu -- test ${ordner} probe legt einen Test an, der grün läuft`, () => {
    const kopie = wegwerfKopie();
    const optionen = { cwd: kopie, encoding: "utf8", env: { ...process.env, NODE_ENV: "test" }, timeout: KIND_FRIST_MS };
    const angelegt = spawnSync(process.execPath, [join(WURZEL, "tools/neu.mjs"), "--wurzel", kopie, "test", ordner, "probe"], optionen);
    assert.equal(angelegt.status, EXIT_OK, angelegt.stderr);
    const datei = `test/${ordner}/probe.test.js`;
    assert.ok(existsSync(join(kopie, datei)), `${datei} fehlt`);
    const lauf = spawnSync(process.execPath, [datei], optionen);
    assert.equal(lauf.status, EXIT_OK, lauf.stdout + lauf.stderr);
  });
}

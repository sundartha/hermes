import assert from "node:assert/strict";
import { test } from "node:test";

import { NENNUNGEN, jsonNutzer, testBestand } from "./json-speicher-nutzung.js";
import { ROOT } from "../helpers.js";

const HILFEN = ["startServer", "startServerExpectExit", "tempDataDir", "readStore", "waitForStoreState"];
const EINGAENGE = ["store", "server", "app"].map((name) => `src/${name}.js`);
const SPEICHER = "../../src/store.js";
const SERVERDATEI = "src/server.js";
const NEU = "test/anrufe/neu.test.js";
const BASIS_HILFE = [
  "export function startServer() {}",
  "export function seedState() {}",
].join("\n");

const dateien = (eintraege) => new Map(Object.entries(eintraege));
const nutzerVon = (eintraege) => jsonNutzer(dateien(eintraege));
const neuerTest = (quelle, weitere = {}) =>
  nutzerVon({ "test/helpers.js": BASIS_HILFE, ...weitere, [NEU]: quelle }).includes(NEU);

test("JSON-Ratsche: eine Nennung des Speichers oder Schalters zaehlt als Nutzung", () => {
  assert.equal(NENNUNGEN.length, 3);
  for (const wort of NENNUNGEN) {
    assert.equal(neuerTest(`const wert = "${wort}";`), true, wort);
    assert.deepEqual(nutzerVon({ "test/fixtures/fall.json": `{"a":"${wort}"}` }), ["test/fixtures/fall.json"], wort);
  }
});

test("JSON-Ratsche: jede JSON-gebundene Hilfe zaehlt als Nutzung", () => {
  for (const name of HILFEN) {
    assert.equal(neuerTest(`import { ${name} } from "../helpers.js";`), true, name);
    assert.equal(neuerTest(`import { ${name} as anders } from "../helpers.js";`), true, name);
    assert.equal(neuerTest(`export const lauf = (dienst) => dienst.${name}();`), true, name);
    assert.equal(neuerTest(`const { ${name} } = await import("../helpers.js");`), true, name);
  }
});

test("JSON-Ratsche: eine Nutzung ueber importierte Testhilfen zaehlt mit", () => {
  const weitere = {
    "test/gemeinsam/huelle.js": [
      'import { startServer } from "../helpers.js";',
      "const innen = () => startServer();",
      "export function hochfahren() { return innen(); }",
    ].join("\n"),
    "test/gemeinsam/weiter.js": 'export { hochfahren as los } from "./huelle.js";',
    "test/gemeinsam/stern.js": 'export * from "./weiter.js";',
    "test/gemeinsam/sofort.js": 'import { startServer } from "../helpers.js";\nawait startServer();',
    "test/gemeinsam/durchgereicht.js": 'export * from "./sofort.js";',
    "test/gemeinsam/standard.js": [
      'import { startServer } from "../helpers.js";',
      "export default function hochfahren() { return startServer(); }",
    ].join("\n"),
    "test/gemeinsam/spaet.js": [
      "export async function laden() {",
      '  const { hochfahren } = await import("./huelle.js");',
      "  return hochfahren();",
      "}",
    ].join("\n"),
  };
  const faelle = [
    'import { hochfahren } from "../gemeinsam/huelle.js";',
    'import { los } from "../gemeinsam/weiter.js";',
    'import { los } from "../gemeinsam/stern.js";',
    'import * as huelle from "../gemeinsam/huelle.js";\nhuelle.hochfahren();',
    'import * as huelle from "../gemeinsam/huelle.js";\nObject.values(huelle);',
    'import * as huelle from "../gemeinsam/huelle.js";\nconst { hochfahren } = huelle;',
    'import "../gemeinsam/sofort.js";',
    'import "../gemeinsam/durchgereicht.js";',
    'import hochfahren from "../gemeinsam/standard.js";',
    'const { hochfahren } = await import("../gemeinsam/huelle.js");',
    'const huelle = await import("../gemeinsam/huelle.js");',
    'import { laden } from "../gemeinsam/spaet.js";',
  ];
  for (const quelle of faelle) assert.equal(neuerTest(quelle, weitere), true, quelle);
});

test("JSON-Ratsche: ungenutzte Teile einer Testhilfe machen eine Testdatei nicht zum Nutzer", () => {
  const weitere = {
    "test/gemeinsam/gemischt.js": [
      'import { startServer, seedState } from "../helpers.js";',
      "export const hochfahren = () => startServer();",
      "export const bestand = () => seedState();",
      "export const WERT = 1;",
    ].join("\n"),
  };
  const faelle = [
    'import { seedState } from "../helpers.js";\nseedState();',
    'import { bestand, WERT } from "../gemeinsam/gemischt.js";\nbestand(WERT);',
    'import * as gemischt from "../gemeinsam/gemischt.js";\ngemischt.bestand();',
    'import * as gemischt from "../gemeinsam/gemischt.js";\nconst { bestand, WERT } = gemischt;',
    'const { WERT } = await import("../gemeinsam/gemischt.js");',
    'import "../gemeinsam/gemischt.js";',
  ];
  for (const quelle of faelle) assert.equal(neuerTest(quelle, weitere), false, quelle);
});

test("JSON-Ratsche: der Import von Speicher, Server oder App zaehlt ohne Postgres-Hilfe", () => {
  for (const eingang of EINGAENGE) {
    const pfad = `../../${eingang}`;
    const faelle = [
      `import * as modul from "${pfad}";`,
      `export const laden = () => import("${pfad}?zweiter-start");`,
      "export const laden = (n) => import(`" + pfad + "?lauf-${n}`);",
      `export const adresse = new URL("${pfad}", import.meta.url).href;`,
      `export const skript = 'await import("./${eingang}")';`,
      "export const skript = `await import(\"./" + eingang + "\"); ${weiter}`;",
    ];
    for (const quelle of faelle) assert.equal(neuerTest(quelle), true, quelle);
  }
  assert.equal(neuerTest(`spawn(process.execPath, ["${SERVERDATEI}"], {});`), true, "Serverstart");
  const hilfe = { "test/gemeinsam/laedt.js": `export const laden = () => import("${SPEICHER}");` };
  assert.equal(neuerTest('import { laden } from "../gemeinsam/laedt.js";', hilfe), true, "ueber Hilfe");
});

test("JSON-Ratsche: mit Postgres-Hilfe zaehlt der Import nicht, die JSON-gebundene Hilfe weiterhin", () => {
  const postgresHilfen = [
    "../pg-helpers.js",
    "../pglite-helfer.js",
    "../abrechnung/server-mit-testdatenbank.js",
    "./hermes-mit-postgres.js",
    "../gemeinsam/echtes-postgres.js",
  ];
  for (const hilfe of postgresHilfen) {
    const kopf = `import { hilfe } from "${hilfe}";\nimport * as speicher from "${SPEICHER}";\n`;
    assert.equal(neuerTest(kopf), false, hilfe);
    assert.equal(neuerTest(`${kopf}import { startServer } from "../helpers.js";`), true, hilfe);
  }
});

test("JSON-Ratsche: Texte, andere Quellen und die Postgres-Hilfen selbst zaehlen nicht", () => {
  const weitere = {
    "test/anrufe/hermes-mit-postgres.js": [
      'import { startServer } from "../helpers.js";',
      "export const starteAnAnbieter = () => startServer();",
    ].join("\n"),
  };
  const faelle = [
    `export const namen = ["${HILFEN.join('", "')}"];`,
    `export const betroffen = [{ pfad: "${SERVERDATEI}" }];`,
    'import { zustand } from "../../src/store/state-ops.js";',
    'export const skript = "const s = \'await import(0)\'";',
    'import { starteAnAnbieter } from "./hermes-mit-postgres.js";\nstarteAnAnbieter();',
  ];
  for (const quelle of faelle) assert.equal(neuerTest(quelle, weitere), false, quelle);
  assert.deepEqual(nutzerVon(weitere), []);
});

const bestand = testBestand(ROOT);

test("JSON-Ratsche: im echten Testbestand ist die JSON-Hilfe Nutzer, die Postgres-Tests nicht", () => {
  const nutzer = jsonNutzer(bestand);
  assert.ok(nutzer.includes("test/helpers.js"));
  assert.equal(nutzer.includes("test/anrufe/iex-a8-beleg.test.js"), false);
  assert.equal(nutzer.includes("test/gemeinsam/hermes-auf-pglite.test.js"), false);
});

test("JSON-Ratsche: ein neuer Testfile mit JSON-Speicher ist im echten Bestand der einzige neue Nutzer", () => {
  const faelle = [
    'import { startServer } from "../helpers.js";\nawait startServer();',
    'import { gateRejectionTexts } from "../gemeinsam/ausgelieferte-ablehnungen.js";',
    `await import("${SPEICHER}");`,
  ];
  const vorher = jsonNutzer(bestand);
  for (const quelle of faelle) {
    const mitNeuem = new Map([...bestand, [NEU, quelle]]);
    const neu = jsonNutzer(mitNeuem).filter((datei) => !vorher.includes(datei));
    assert.deepEqual(neu, [NEU], quelle);
  }
});

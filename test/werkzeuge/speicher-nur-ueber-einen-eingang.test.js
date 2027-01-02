import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const SPEICHER = "speicher";
const EINGANG = "src/store/eingang.ts";
const NUTZER = "src/anrufe/eingang.ts";
const START = "src/server.js";
const INNENTEIL = "src/store/speicher-aufbau.ts";
const ANRUFE_UEBER_ALLE_KUNDEN = "src/anrufe/ueber-alle-kunden.ts";
const NUMMERN_UEBER_ALLE_KUNDEN = "src/nummern/ueber-alle-kunden.ts";
const RUECKFRAGE_UEBER_ALLE_KUNDEN = "src/consult/ueber-alle-kunden.ts";
const ABRECHNUNG_UEBER_ALLE_KUNDEN = "src/billing/ueber-alle-kunden.ts";
const ANRUFDATEN_UEBER_ALLE_KUNDEN = "src/anrufdaten/anruf-finden.ts";
const LESER_UEBER_ALLE_KUNDEN = [
  ANRUFDATEN_UEBER_ALLE_KUNDEN,
  ANRUFE_UEBER_ALLE_KUNDEN,
  "src/betrieb/kundenkennzahlen-sql.ts",
  "src/betrieb/tagessummen-sql.ts",
  ABRECHNUNG_UEBER_ALLE_KUNDEN,
  RUECKFRAGE_UEBER_ALLE_KUNDEN,
  NUMMERN_UEBER_ALLE_KUNDEN,
  "src/store/kunde-mit-faelligem.ts",
  INNENTEIL,
];
const ZEITGRENZE = { timeout: 120_000 };
const UEBER_ALLE_KUNDEN = "src/db/ueber-alle-kunden.ts";
const GESPERRTE_WEGE = ["src/anrufe/routen/api-calls.ts", "src/mcp/eingang.ts", "src/kundenkonto/eingang.ts", "src/kundendaten/eingang.ts", "src/anrufdaten/eingang.ts", "src/nummern/onboarding.ts", "src/consult/eingang.ts", "src/posteingang/eingang.ts", "src/betrieb/eingang.ts", "src/billing/eingang.ts", START];

const karte = karteAus(echteKarte());

function alleBefunde(von, nach) {
  const { eingaenge, innereien, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...innereien, ...richtung];
}

function sperrBefunde(von, nach) {
  return bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] }).innereien;
}

async function moduleInSrc() {
  const lauf = await skriptLauf(
    "depcruise",
    [join(WURZEL, "node_modules/.bin/depcruise"), "src", "--no-config", "--include-only", "^src", "--output-type", "json"],
    { cwd: WURZEL },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  return JSON.parse(lauf.stdout).modules;
}

for (const von of [NUTZER, START]) {
  test(`Speicher-Eingang: im gesperrten Ordner src/store/ ist für ${von} nur ${EINGANG} frei, ${INNENTEIL} bleibt gesperrt`, () => {
    assert.deepEqual(sperrBefunde(von, EINGANG), []);
    const zeilen = sperrBefunde(von, INNENTEIL);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.ok(zeilen[0].includes(`${INNENTEIL} gehört zu den Innereien von ${SPEICHER}`), zeilen[0]);
  });
}

for (const von of GESPERRTE_WEGE) {
  test(`Lesen über alle Kunden: importiert ${von} die Funktion direkt, ist die Architekturprüfung rot`, () => {
    const zeilen = alleBefunde(von, UEBER_ALLE_KUNDEN);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.ok(zeilen[0].includes(`${UEBER_ALLE_KUNDEN} gehört zu den Innereien von ${SPEICHER}`), zeilen[0]);
  });
}

for (const [bereich, datei] of [
  ["den Anrufdaten", ANRUFDATEN_UEBER_ALLE_KUNDEN],
  ["den Anrufen", ANRUFE_UEBER_ALLE_KUNDEN],
  ["den Nummern", NUMMERN_UEBER_ALLE_KUNDEN],
  ["der Rückfrage", RUECKFRAGE_UEBER_ALLE_KUNDEN],
  ["der Abrechnung", ABRECHNUNG_UEBER_ALLE_KUNDEN],
]) {
  test(`Lesen über alle Kunden: bei ${bereich} darf nur ${datei} die Funktion importieren`, () => {
    assert.deepEqual(alleBefunde(datei, UEBER_ALLE_KUNDEN), []);
  });
}

test("Lesen über alle Kunden: in src/ importieren nur Kundenkennzahlen und Tagessummen des Betriebs, Sprachminuten, Anrufkosten und Kundenmails der Abrechnung, Rückfrage, Nummern, Anrufsuche, Ausfall-Wächter, Aufräumläufe, Auflegen offener Leitungen und src/store/speicher-aufbau.ts die Funktion, jeder weitere Nutzer wird hier bewusst eingetragen", ZEITGRENZE, async () => {
  const nutzer = (await moduleInSrc()).filter(({ dependencies }) => dependencies.some(({ resolved }) => resolved === UEBER_ALLE_KUNDEN));
  assert.deepEqual(nutzer.map(({ source }) => source).sort(), LESER_UEBER_ALLE_KUNDEN);
});

test("Lesen über alle Kunden: src/store/eingang.ts gibt die Funktion nicht an die Bereiche weiter", async () => {
  const fassade = await import("../../src/store/eingang.ts");
  assert.equal("liesUeberAlleKunden" in fassade, false);
});

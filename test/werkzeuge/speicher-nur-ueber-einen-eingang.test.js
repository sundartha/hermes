import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const SPEICHER = "speicher";
const EINGANG = "src/store/eingang.js";
const NUTZER = "src/anrufe/eingang.ts";
const START = "src/server.js";
const INNENTEIL = "src/store/pg.js";
const LESER_UEBER_ALLE_KUNDEN = [
  "src/store/aktive-anrufe-sql.js",
  "src/store/anruf-finden.ts",
  "src/store/anruf-stand-sql.ts",
  "src/store/anrufkosten-sql.ts",
  "src/store/ausfall-sql.ts",
  "src/store/kunde-mit-faelligem.ts",
  "src/store/kundenkennzahlen-sql.ts",
  "src/store/kundenmail-sql.ts",
  "src/store/leitung-auflegen-sql.ts",
  "src/store/nummern-lesen.ts",
  "src/store/offene-auftraege-sql.ts",
  "src/store/offene-sprachminuten-sql.ts",
  INNENTEIL,
  "src/store/start-sperre.js",
  "src/store/tagessummen-sql.ts",
];
const ZEITGRENZE = { timeout: 120_000 };
const UEBER_ALLE_KUNDEN = "src/db/ueber-alle-kunden.ts";
const KUNDENWEGE = ["src/anrufe/routen/api-calls.ts", "src/mcp/eingang.ts", "src/kundenkonto/eingang.ts"];

const karte = karteAus(echteKarte());

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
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

for (const von of KUNDENWEGE) {
  test(`Lesen über alle Kunden: importiert ${von} die Funktion direkt, ist die Architekturprüfung rot`, () => {
    const zeilen = importBefunde(von, UEBER_ALLE_KUNDEN);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.match(zeilen[0], /ist kein Eingang von speicher/);
  });
}

test("Lesen über alle Kunden: in src/ importieren nur laufende Anrufe, Anrufsuche, Anrufstand, Anrufkosten, Ausfall-Wächter, Aufräumläufe, Kundenkennzahlen, Kundenmails, Auflegen offener Leitungen, Nummernsuche, Auftragsabgleich, Sprachminuten, Startprüfung, Tagessummen und src/store/pg.js die Funktion, jeder weitere Nutzer wird hier bewusst eingetragen", ZEITGRENZE, async () => {
  const nutzer = (await moduleInSrc()).filter(({ dependencies }) => dependencies.some(({ resolved }) => resolved === UEBER_ALLE_KUNDEN));
  assert.deepEqual(nutzer.map(({ source }) => source).sort(), LESER_UEBER_ALLE_KUNDEN);
});

test("Lesen über alle Kunden: src/store/eingang.js gibt die Funktion nicht an die Bereiche weiter", async () => {
  const fassade = await import("../../src/store/eingang.js");
  assert.equal("liesUeberAlleKunden" in fassade, false);
});

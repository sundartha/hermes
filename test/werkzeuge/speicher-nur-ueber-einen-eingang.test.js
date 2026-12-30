import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { KARTE, echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const SPEICHER = "speicher";
const EINGANG = "src/store/eingang.js";
const AUDIT_UMZUG = [
  { frueher: "src/audit-store.js", jetzt: "src/store/audit-store.js" },
  { frueher: "src/durable-audit.js", jetzt: "src/store/durable-audit.js" },
];
const EINGANG_UMZUG = { frueher: "src/store.js", jetzt: EINGANG };
const AUDIT_DATEIEN = AUDIT_UMZUG.map(({ jetzt }) => jetzt);
const FRUEHERE_AUDIT_DATEIEN = AUDIT_UMZUG.map(({ frueher }) => frueher);
const QUELLEN = ["src/store/", "src/db/"];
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
  "src/store/nummern-sql.js",
  "src/store/offene-auftraege-sql.js",
  "src/store/offene-sprachminuten-sql.ts",
  INNENTEIL,
  "src/store/start-sperre.js",
  "src/store/tagessummen-sql.ts",
];
const UNTERDRUECKUNGEN = "eslint-suppressions.json";
const ZEITGRENZE = { timeout: 120_000 };
const UEBER_ALLE_KUNDEN = "src/db/ueber-alle-kunden.ts";
const KUNDENWEGE = ["src/anrufe/routen/api-calls.ts", "src/mcp/eingang.ts", "src/kundenkonto/eingang.ts"];

const roh = echteKarte();
const karte = karteAus(roh);
const speicher = roh.bausteine.find((eintrag) => eintrag.baustein === SPEICHER);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

function sperrBefunde(von, nach) {
  return bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] }).innereien;
}

let modulListe;
async function moduleInSrc() {
  const lauf = await skriptLauf(
    "depcruise",
    [join(WURZEL, "node_modules/.bin/depcruise"), "src", "--no-config", "--include-only", "^src", "--output-type", "json"],
    { cwd: WURZEL },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  return JSON.parse(lauf.stdout).modules;
}

function module() {
  modulListe ??= moduleInSrc();
  return modulListe;
}

async function importeAmEingangVorbei() {
  const modules = await module();
  const fremde = modules.filter(({ source }) => bausteinVon(source) !== SPEICHER);
  return fremde.flatMap(({ source, dependencies }) => {
    const vorbei = dependencies.filter(({ resolved }) => resolved !== EINGANG && bausteinVon(resolved) === SPEICHER);
    return vorbei.map(({ resolved }) => `${source} → ${resolved}`);
  });
}

test("Speicher-Eingang: der Baustein speicher hat in der echten Karte genau den einen Eingang src/store/eingang.js", () => {
  assert.ok(speicher, `${KARTE} führt keinen Baustein ${SPEICHER}`);
  assert.deepEqual(speicher.eingaenge, [EINGANG]);
});

for (const audit of AUDIT_DATEIEN) {
  test(`Speicher-Eingang: importiert ein Bereich ${audit} direkt, meldet die Prüfung genau einen Befund „ist kein Eingang von speicher“`, () => {
    assert.equal(bausteinVon(audit), SPEICHER, `${audit} gehört nicht zu ${SPEICHER}, die Prüfung sähe den Import gar nicht`);
    const zeilen = importBefunde(NUTZER, audit);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.match(zeilen[0], /ist kein Eingang von speicher/);
  });
}

test("Speicher-Eingang: importiert ein Bereich src/store/eingang.js, meldet die Prüfung nichts", () => {
  assert.equal(bausteinVon(EINGANG), SPEICHER);
  assert.deepEqual(importBefunde(NUTZER, EINGANG), []);
});

for (const von of [NUTZER, START]) {
  test(`Speicher-Eingang: im gesperrten Ordner src/store/ ist für ${von} nur ${EINGANG} frei, ${INNENTEIL} bleibt gesperrt`, () => {
    assert.deepEqual(sperrBefunde(von, EINGANG), []);
    const zeilen = sperrBefunde(von, INNENTEIL);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.ok(zeilen[0].includes(`${INNENTEIL} gehört zu den Innereien von ${SPEICHER}`), zeilen[0]);
  });
}

test("Speicher-Eingang: keine Datei in src/ außerhalb des Speichers, auch nicht der Start, importiert eine Speicherdatei außer src/store/eingang.js", ZEITGRENZE, async () => {
  assert.deepEqual(await importeAmEingangVorbei(), [], `diese Importe müssen über ${EINGANG} laufen`);
});

for (const von of KUNDENWEGE) {
  test(`Lesen über alle Kunden: importiert ${von} die Funktion direkt, ist die Architekturprüfung rot`, () => {
    const zeilen = importBefunde(von, UEBER_ALLE_KUNDEN);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.match(zeilen[0], /ist kein Eingang von speicher/);
  });
}

test("Lesen über alle Kunden: in src/ importieren nur laufende Anrufe, Anrufsuche, Anrufstand, Anrufkosten, Ausfall-Wächter, Aufräumläufe, Kundenkennzahlen, Kundenmails, Auflegen offener Leitungen, Nummernsuche, Auftragsabgleich, Sprachminuten, Startprüfung, Tagessummen und src/store/pg.js die Funktion, jeder weitere Nutzer wird hier bewusst eingetragen", ZEITGRENZE, async () => {
  const nutzer = (await module()).filter(({ dependencies }) => dependencies.some(({ resolved }) => resolved === UEBER_ALLE_KUNDEN));
  assert.deepEqual(nutzer.map(({ source }) => source).sort(), LESER_UEBER_ALLE_KUNDEN);
});

test("Lesen über alle Kunden: src/store/eingang.js gibt die Funktion nicht an die Bereiche weiter", async () => {
  const fassade = await import("../../src/store/eingang.js");
  assert.equal("liesUeberAlleKunden" in fassade, false);
});

test("Speicher-Eingang: src/store/eingang.js reicht makeAuditStore und makeDurableAudit als Funktionen weiter", async () => {
  const fassade = await import("../../src/store/eingang.js");
  assert.equal(typeof fassade.makeAuditStore, "function", "src/store/eingang.js liefert makeAuditStore nicht");
  assert.equal(typeof fassade.makeDurableAudit, "function", "src/store/eingang.js liefert makeDurableAudit nicht");
});

test("Speicher-Eingang: die Audit-Dateien brauchen weder am alten noch am neuen Ort eine ESLint-Unterdrückung", () => {
  const unterdrueckt = JSON.parse(readFileSync(join(WURZEL, UNTERDRUECKUNGEN), "utf8"));
  const audit = [...FRUEHERE_AUDIT_DATEIEN, ...AUDIT_DATEIEN];
  assert.deepEqual(Object.keys(unterdrueckt).filter((datei) => audit.includes(datei)), []);
});

for (const { frueher, jetzt } of [EINGANG_UMZUG, ...AUDIT_UMZUG]) {
  test(`Speicher-Umzug: ${frueher} liegt jetzt in ${jetzt}`, () => {
    assert.ok(existsSync(join(WURZEL, jetzt)), `${jetzt} fehlt`);
    assert.ok(!existsSync(join(WURZEL, frueher)), `${frueher} gibt es noch, die Datei gehört nach ${jetzt}`);
  });
}

test("Speicher-Umzug: speicher.quellen sind genau src/store/ und src/db/", () => {
  assert.deepEqual(speicher.quellen, QUELLEN);
});

test("Speicher-Umzug: javascriptBestand nennt die Audit-Dateien am neuen Ort", () => {
  const bestand = roh.javascriptBestand;
  assert.deepEqual(AUDIT_DATEIEN.filter((pfad) => !bestand.includes(pfad)), [], "javascriptBestand muss die neuen Pfade nennen");
  assert.deepEqual(FRUEHERE_AUDIT_DATEIEN.filter((pfad) => bestand.includes(pfad)), [], "javascriptBestand nennt noch die alten Pfade");
});

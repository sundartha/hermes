import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const NUMMERN = "nummern";
const EINGANG = "src/nummern/eingang.ts";
const EINGANG_FUER_TESTS = "^src/nummern/eingang\\.ts$";
const INNERE_DATEI = "src/nummern/probe.ts";
const ABRECHNUNG = "src/billing/contract-end-cleanup.ts";
const START = "src/server.js";
const NUMMERN_ABGLEICH = "src/billing/nummern-abgleich.ts";
const NUMMERN_ORDNER = "src/nummern/";
const BISHERIGE_INNERE_DATEIEN = [
  "src/worker/provisioning.ts",
  "src/worker/provisioning-orchestrator.ts",
  "src/worker/nummerntausch.ts",
  "src/queue/registry.ts",
  "src/queue/adapters/memory/queue.ts",
  "src/onboarding.ts",
  "src/release-reconcile.ts",
  "src/telephony/provisioning-geo.ts",
];
const NUTZT_VORHER = ["abrechnung", "elevenlabs"];
const QUELLTEXT = /\.(?:[cm]?js|ts)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`]([^"'`]+)["'`]/g;
const LADESTELLE = /(?:\bfrom\b|\bimport\b|\brequire\s*\(|\bpathToFileURL\s*\(|\bnew\s+URL\s*\(|\bjoin\s*\(|\bresolve\s*\()([^\n]*)/g;
const PLATZHALTER = /\$\{[^}]*\}/g;
const ARGUMENTGRENZE = /["'`]\s*,\s*["'`]/g;
const VERKETTUNG = /["'`]\s*\+\s*["'`]/g;
const SRC_PFAD = /(?:^|[^\w.-])src\/([\w./-]+)/g;
const ENDUNGEN = ["", ".ts", ".js"];
const DIESE_DATEI = "test/werkzeuge/nummern-nur-ueber-einen-eingang.test.js";

const roh = echteKarte();
const karte = karteAus(roh);
const nummern = roh.bausteine.find((eintrag) => eintrag.baustein === NUMMERN);

const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function befunde(importe) {
  const dateien = [...new Set(importe.flatMap(({ von, nach }) => [von, nach]))];
  return Object.values(bausteinPruefung(karte, { dateien, importe })).filter(Array.isArray).flat();
}

const keinEingangZeilen = (zeilen) => zeilen.filter((zeile) => zeile.includes(`ist kein Eingang von ${NUMMERN}`));

function ziel(datei, angabe) {
  if (!angabe.startsWith(".")) return null;
  const neben = normalize(join(dirname(datei), angabe));
  if (neben.startsWith("src/")) return neben;
  const vonWurzel = normalize(angabe);
  return vonWurzel.startsWith("src/") ? vonWurzel : null;
}

function quelldateien() {
  return execFileSync("git", ["ls-files", "src", "scripts", "test"], { cwd: WURZEL, encoding: "utf8" })
    .split("\n")
    .filter((datei) => QUELLTEXT.test(datei));
}

function zusammengesetzt(ausdruck) {
  return ausdruck.replace(PLATZHALTER, "").replace(ARGUMENTGRENZE, "/").replace(VERKETTUNG, "");
}

function geladenePfade(text, vorhanden) {
  const stellen = [...text.matchAll(LADESTELLE)].map(([, rest]) => zusammengesetzt(rest));
  const pfade = stellen.flatMap((stelle) => [...stelle.matchAll(SRC_PFAD)].map(([, rest]) => `src/${rest.replace(/[./]+$/, "")}`));
  return pfade.flatMap((pfad) => ENDUNGEN.map((endung) => pfad + endung).filter((kandidat) => vorhanden.has(kandidat)).slice(0, 1));
}

const amEingangVorbei = (pfade) => pfade.filter((nach) => nach !== EINGANG && bausteinVon(nach) === NUMMERN);

function importZiele(datei) {
  const text = readFileSync(join(WURZEL, datei), "utf8");
  return [...text.matchAll(IMPORT)].map(([, angabe]) => ziel(datei, angabe));
}

function zusammengesetztAusserhalbDesBereichs() {
  const dateien = quelldateien();
  const vorhanden = new Set(execFileSync("git", ["ls-files", "src"], { cwd: WURZEL, encoding: "utf8" }).split("\n"));
  return dateien
    .filter((datei) => datei !== DIESE_DATEI && !(datei.startsWith("src/") && bausteinVon(datei) === NUMMERN))
    .flatMap((datei) => amEingangVorbei(geladenePfade(readFileSync(join(WURZEL, datei), "utf8"), vorhanden)).map((nach) => `${datei} → ${nach}`));
}

function importeAusserhalbDesBereichs() {
  return quelldateien().flatMap((datei) => {
    if (datei.startsWith("src/") && bausteinVon(datei) === NUMMERN) return [];
    const ziele = importZiele(datei);
    const vorbei = ziele.filter((nach) => nach !== null && nach !== EINGANG && bausteinVon(nach) === NUMMERN);
    return vorbei.map((nach) => `${datei} → ${nach}`);
  });
}

test("Nummern-Eingang: der Baustein nummern hat in der echten Karte genau den einen Eingang src/nummern/eingang.ts", () => {
  assert.deepEqual(nummern.eingaenge, [EINGANG], `erwartet genau einen Eingang ${EINGANG}, bekommen: ${JSON.stringify(nummern.eingaenge)}`);
});

test("Nummern-Eingang: der Eingang liegt im Ordner src/nummern/ und gehört zu nummern", () => {
  assert.equal(bausteinVon(EINGANG), NUMMERN, `${EINGANG} muss zum Baustein nummern gehören`);
  assert.equal(bausteinVon(INNERE_DATEI), NUMMERN, `${INNERE_DATEI} muss über den Ordner src/nummern/ zu nummern gehören`);
});

test("Nummern-Eingang: importiert die Abrechnung eine andere Datei des Bereichs, meldet die Prüfung „ist kein Eingang von nummern“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: ABRECHNUNG, nach: INNERE_DATEI }]));
  assert.equal(zeilen.length, 1, `erwartet genau einen Befund „ist kein Eingang von nummern“ für ${ABRECHNUNG} → ${INNERE_DATEI}, bekommen: ${JSON.stringify(zeilen)}`);
});

test("Nummern-Eingang: ein Import des Eingangs ist kein Befund „ist kein Eingang von nummern“", () => {
  assert.deepEqual(keinEingangZeilen(befunde([{ von: START, nach: EINGANG }])), []);
});

test("Nummern-Eingang: Tests erreichen den Bereich nur über den Eingang", () => {
  const muster = (roh.testEingaenge ?? []).map((eintrag) => new RegExp(eintrag));
  assert.ok(roh.testEingaenge.includes(EINGANG_FUER_TESTS), `testEingaenge nennt ${EINGANG_FUER_TESTS}`);
  const offen = BISHERIGE_INNERE_DATEIEN.filter((datei) => muster.some((eintrag) => eintrag.test(datei)));
  assert.deepEqual(offen, [], "kein Muster in testEingaenge öffnet eine innere Datei des Bereichs nummern für Tests");
});

test("Nummern-Eingang: die Altlast abrechnung → nummern ist gestrichen", () => {
  const paar = roh.altlast.filter(({ von, nach }) => von === "abrechnung" && nach === NUMMERN);
  assert.deepEqual(paar, [], "erwartet keine Altlast abrechnung → nummern mehr in tools/bausteine.json");
});

test("Nummern-Eingang: nummern nutzt nichts Neues", () => {
  assert.deepEqual([...nummern.nutzt].sort(), NUTZT_VORHER);
});

test("Nummern-Eingang: kein Code in src/, scripts/ oder test/ außerhalb des Bereichs importiert eine Nummern-Datei am Eingang vorbei", () => {
  const vorbei = importeAusserhalbDesBereichs();
  assert.deepEqual(vorbei, [], `erwartet nur Importe über ${EINGANG}, gefunden ${vorbei.length}: ${vorbei.slice(0, 10).join(", ")}`);
});

test("Nummern-Eingang: den Tageslauf runNummernAbgleich bezieht außerhalb von src/nummern/ niemand an src/nummern/eingang.ts vorbei", () => {
  const vorbei = quelldateien()
    .filter((datei) => !datei.startsWith(NUMMERN_ORDNER) && importZiele(datei).includes(NUMMERN_ABGLEICH));
  assert.deepEqual(vorbei, [], `erwartet keinen direkten Import von ${NUMMERN_ABGLEICH} außerhalb von ${NUMMERN_ORDNER}, gefunden: ${vorbei.join(", ")}`);
});

test("Nummern-Eingang: der Eingang reicht den Tageslauf runNummernAbgleich und die Freigabe nummernFreigabe weiter", async () => {
  const eingang = await import("../../src/nummern/eingang.ts");
  assert.equal(typeof eingang.runNummernAbgleich, "function", "src/nummern/eingang.ts reicht runNummernAbgleich weiter");
  assert.equal(typeof eingang.nummernFreigabe?.gebeFehlgeschlageneNummernFrei, "function", "nummernFreigabe enthält gebeFehlgeschlageneNummernFrei");
  assert.equal(typeof eingang.nummernFreigabe?.releaseTenantNumbersOnErase, "function", "nummernFreigabe enthält releaseTenantNumbersOnErase");
});

const VORHANDEN = new Set(["src/nummern/eingang.ts", "src/queue/adapters/memory/queue.ts", "src/worker/provisioning.ts", "src/queue/registry.ts"]);

test("Nummern-Eingang: ein Kindskript, das eine Nummern-Datei über einen Template-Pfad mit Platzhalter lädt, zählt als Import am Eingang vorbei", () => {
  const kindskript = "const skript = `import { makeMemoryQueue } from \"${WURZEL}/src/queue/adapters/memory/queue.ts\";`;";
  assert.deepEqual(amEingangVorbei(geladenePfade(kindskript, VORHANDEN)), ["src/queue/adapters/memory/queue.ts"]);
});

test("Nummern-Eingang: ein mit join aus Teilen zusammengesetzter Pfad auf eine Nummern-Datei zählt als Import am Eingang vorbei", () => {
  const ladung = 'const modul = await import(pathToFileURL(join(WURZEL, "src", "worker", "provisioning.ts")).href);';
  assert.deepEqual(amEingangVorbei(geladenePfade(ladung, VORHANDEN)), ["src/worker/provisioning.ts"]);
});

test("Nummern-Eingang: ein mit + verketteter Pfad ohne Endung auf eine Nummern-Datei zählt als Import am Eingang vorbei", () => {
  const ladung = 'const modul = resolve(WURZEL, "src/queue/" + "registry");';
  assert.deepEqual(amEingangVorbei(geladenePfade(ladung, VORHANDEN)), ["src/queue/registry.ts"]);
});

test("Nummern-Eingang: ein zusammengesetzter Pfad auf den Eingang und ein Pfad als Kartendatum sind kein Import am Eingang vorbei", () => {
  const text = [
    'const eingang = pathToFileURL(join(WURZEL, "src", "nummern", "eingang.ts")).href;',
    'const kante = { von: "src/worker/provisioning.ts", nach: "src/elevenlabs/nummern-port.ts" };',
  ].join("\n");
  assert.deepEqual(amEingangVorbei(geladenePfade(text, VORHANDEN)), []);
});

test("Nummern-Eingang: kein Code in src/, scripts/ oder test/ außerhalb des Bereichs lädt eine Nummern-Datei über einen zusammengesetzten Pfad am Eingang vorbei", () => {
  const vorbei = zusammengesetztAusserhalbDesBereichs();
  assert.deepEqual(vorbei, [], `erwartet nur Ladungen über ${EINGANG}, gefunden ${vorbei.length}: ${vorbei.slice(0, 10).join(", ")}`);
});

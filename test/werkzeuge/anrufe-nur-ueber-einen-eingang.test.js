import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ANRUFE = "anrufe";
const EINGANG = "src/anrufe/eingang.ts";
const EINGANG_FUER_TESTS = "^src/anrufe/eingang\\.ts$";
const MCP_NUTZER = "src/mcp/status.ts";
const INNERE_DATEI = "src/anrufe/texte-erzeugen.ts";
const KIND_FRIST_MS = 120_000;
const GROSSE_AUSGABE = 268_435_456;

const NUTZER_DES_EINGANGS = [
  "src/mcp/anruf-ergebnis.ts",
  "src/mcp/gateway.ts",
  "src/mcp/status.ts",
  "src/mcp/widget-beschriftungen.ts",
  "src/inbox-entry.ts",
];
const SPAETER_NACH_BEGRIFFE = ["src/call-result.ts", "src/telephony/failure-reason.ts"];

const NAMEN_DES_EINGANGS = [
  "ergebnisZustand",
  "erzeugeAbrechnungsverfolgung",
  "erzeugeTexte",
  "isSubstantialCallerText",
  "placeCallHopFristMs",
  "terminLage",
];

const MCP = "mcp";
const TEXTERZEUGUNG = "src/anrufe/texte-erzeugen.ts";
const REGEL_MODULWEITE_SAMMLUNG = "hermes/modulweite-sammlung";
const BESTAND_MODULWEITE_SAMMLUNG = "tools/basis/modulweite-sammlung.json";
const MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE = ["src/mcp/anruf-ergebnis.ts", "src/mcp/gateway.ts"];
const NUTZER_DER_TEXTERZEUGUNG_IN_MCP = [
  "src/mcp/status.ts",
  "src/mcp/widget-beschriftungen.ts",
  "src/mcp/anruf-lesen.ts",
  "src/mcp/anruf-starten.ts",
];
const DIENSTE_DER_TEXTERZEUGUNG = ["texteFuer", "zusammenfassungIn"];

const GESTRICHENE_EINGAENGE = [
  "src/anrufe/texte-erzeugen.ts",
  "src/telephony/anruf-fristen.ts",
  "src/telephony/ergebnis-zustand.ts",
  "src/claude.js",
  "src/llm.js",
  "src/llm/registry.ts",
  "src/telephony/call-termination.ts",
  "src/telephony/fristen-lauf.ts",
  "src/telephony/outbound-gates.ts",
];

const ALTLAST_AUF_MASTER = [
  { von: "abrechnung", nach: "anmeldung" },
  { von: "abrechnung", nach: "anrufe" },
  { von: "abrechnung", nach: "selbstbedienung" },
  { von: "anmeldung", nach: "abrechnung" },
  { von: "anmeldung", nach: "anrufe" },
  { von: "anmeldung", nach: "betrieb" },
  { von: "anmeldung", nach: "selbstbedienung" },
  { von: "anmeldung", nach: "start" },
  { von: "basis", nach: "konfiguration" },
  { von: "basis", nach: "sperrdaten" },
  { von: "konfiguration", nach: "anrufe" },
  { von: "konfiguration", nach: "start" },
  { von: "posteingang", nach: "anmeldung" },
  { von: "posteingang", nach: "anrufe" },
  { von: "selbstbedienung", nach: "betrieb" },
  { von: "speicher", nach: "anrufe" },
  { von: "texte", nach: "anrufe" },
];

const NUTZT_AUF_MASTER = {
  mcp: ["oberflaeche"],
  nummern: ["abrechnung", "elevenlabs"],
  anmeldung: ["telefonie", "elevenlabs"],
  selbstbedienung: ["abrechnung", "anmeldung"],
  anrufe: ["rueckfrage", "abrechnung", "telefonie", "elevenlabs"],
  elevenlabs: ["anrufe", "abrechnung"],
};

const roh = echteKarte();
const karte = karteAus(roh);
const anrufe = roh.bausteine.find((eintrag) => eintrag.baustein === ANRUFE);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function befunde(importe) {
  const dateien = [...new Set(importe.flatMap(({ von, nach }) => [von, nach]))];
  return Object.values(bausteinPruefung(karte, { dateien, importe })).filter(Array.isArray).flat();
}

const keinEingangZeilen = (zeilen) =>
  zeilen.filter((zeile) => zeile.includes(`ist kein Eingang von ${ANRUFE}`));

function importZiele(dateien = NUTZER_DES_EINGANGS) {
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    [
      ...dateien,
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "json",
    ],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  const { modules } = JSON.parse(ausgabe);
  return modules
    .filter(({ source }) => dateien.some((pfad) => (pfad.endsWith("/") ? source.startsWith(pfad) : source === pfad)))
    .flatMap(({ source, dependencies }) =>
      dependencies.map(({ resolved, dependencyTypes }) => ({
        von: source,
        nach: resolved,
        nurTyp: dependencyTypes.includes("type-only"),
      })),
    );
}

const quellenVon = (name) => roh.bausteine.find((eintrag) => eintrag.baustein === name).quellen;

test("Anrufe-Eingang: eingaenge von anrufe nennt src/anrufe/eingang.ts", () => {
  assert.ok(
    anrufe.eingaenge.includes(EINGANG),
    `eingaenge von anrufe nennt ${EINGANG}, bekommen: ${JSON.stringify(anrufe.eingaenge)}`,
  );
});

test("Anrufe-Eingang: der Eingang src/anrufe/eingang.ts gehört zum Baustein anrufe", () => {
  assert.equal(
    bausteinVon(EINGANG),
    ANRUFE,
    `${EINGANG} muss über den Ordner src/anrufe/ zu anrufe gehören`,
  );
});

test("Anrufe-Eingang: importiert src/mcp/status.ts src/anrufe/texte-erzeugen.ts direkt, meldet die Prüfung genau einmal „ist kein Eingang von anrufe“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: MCP_NUTZER, nach: INNERE_DATEI }]));
  assert.equal(
    zeilen.length,
    1,
    `erwartet genau einen Befund „ist kein Eingang von anrufe“ für ${MCP_NUTZER} → ${INNERE_DATEI}, bekommen: ${JSON.stringify(zeilen)}`,
  );
});

test("Anrufe-Eingang: importiert src/mcp/status.ts src/anrufe/eingang.ts, ist das kein Befund „ist kein Eingang von anrufe“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: MCP_NUTZER, nach: EINGANG }]));
  assert.deepEqual(zeilen, [], `${MCP_NUTZER} → ${EINGANG} ist erlaubt`);
});

test("Anrufe-Eingang: die vier MCP-Dateien und der Posteingang importieren aus anrufe nur über src/anrufe/eingang.ts (call-result und failure-reason ausgenommen)", () => {
  const vorbei = importZiele()
    .filter(
      ({ nach }) =>
        nach !== EINGANG && !SPAETER_NACH_BEGRIFFE.includes(nach) && bausteinVon(nach) === ANRUFE,
    )
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `erwartet nur Importe über ${EINGANG}, gefunden: ${vorbei.join(", ")}`);
});

test("Anrufe-Eingang: die Einträge, die danach außerhalb von anrufe und start keinen Nutzer mehr haben, stehen nicht mehr in eingaenge", () => {
  const noch = GESTRICHENE_EINGAENGE.filter((pfad) => anrufe.eingaenge.includes(pfad));
  assert.deepEqual(noch, [], `diese Einträge stehen noch in eingaenge von anrufe: ${noch.join(", ")}`);
});

test("Anrufe-Eingang: testEingaenge nennt src/anrufe/eingang.ts", () => {
  assert.ok(
    roh.testEingaenge.includes(EINGANG_FUER_TESTS),
    `testEingaenge nennt ${EINGANG_FUER_TESTS}`,
  );
});

test("Anrufe-Eingang: die Altlast ist dieselbe wie auf master", () => {
  assert.deepEqual(
    roh.altlast,
    ALTLAST_AUF_MASTER,
    "die Altlast-Liste in tools/bausteine.json bleibt wie auf master",
  );
});

test("Anrufe-Eingang: kein Baustein bekommt einen neuen nutzt-Eintrag", () => {
  const neu = roh.bausteine.flatMap(({ baustein, nutzt }) =>
    nutzt
      .filter((eintrag) => !(NUTZT_AUF_MASTER[baustein] ?? []).includes(eintrag))
      .map((eintrag) => `${baustein} → ${eintrag}`),
  );
  assert.deepEqual(neu, [], `erwartet keinen neuen nutzt-Eintrag, neu: ${neu.join(", ")}`);
});

test("Anrufe-Eingang: der Eingang reicht genau die Namen weiter, die MCP und Posteingang aus anrufe brauchen", async () => {
  const eingang = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.deepEqual(
    Object.keys(eingang).toSorted(),
    NAMEN_DES_EINGANGS,
    `${EINGANG} reicht genau ${NAMEN_DES_EINGANGS.join(", ")} weiter`,
  );
});

test("Anrufe-Eingang: erzeugeTexte aus dem Eingang baut je Aufruf ein eigenes Objekt mit texteFuer und zusammenfassungIn", async () => {
  const { erzeugeTexte } = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.equal(typeof erzeugeTexte, "function", `${EINGANG} reicht die Erzeugerfunktion erzeugeTexte weiter`);
  const erstes = erzeugeTexte();
  const zweites = erzeugeTexte();
  for (const name of DIENSTE_DER_TEXTERZEUGUNG) {
    assert.equal(typeof erstes?.[name], "function", `das Objekt aus erzeugeTexte() hat die Funktion ${name}`);
  }
  assert.notEqual(erstes, zweites, "jeder Aufruf von erzeugeTexte() baut ein neues Objekt, kein geteiltes Modulobjekt");
});

test("Anrufe-Eingang: erzeugeAbrechnungsverfolgung aus dem Eingang baut je Aufruf eine eigene Verfolgung, deren Warten genau auf ihre laufenden Abrechnungen wartet", async () => {
  const { erzeugeAbrechnungsverfolgung } = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.equal(typeof erzeugeAbrechnungsverfolgung, "function", `${EINGANG} reicht die Erzeugerfunktion erzeugeAbrechnungsverfolgung weiter`);
  const verfolgung = erzeugeAbrechnungsverfolgung();
  const andere = erzeugeAbrechnungsverfolgung();
  assert.notEqual(verfolgung, andere, "jeder Aufruf von erzeugeAbrechnungsverfolgung() baut ein neues Objekt, kein geteiltes Modulobjekt");
  const abrechnung = Promise.withResolvers();
  const stand = { abgerechnet: false };
  await verfolgung.terminateAndBillCall({
    persistEnd: () => null,
    bill: () => abrechnung.promise.then(() => {
      stand.abgerechnet = true;
    }),
    callId: "call_verfolgt",
  });
  await andere.warteAufOffeneAbrechnungen();
  assert.equal(stand.abgerechnet, false, "eine andere Verfolgung wartet nicht auf die Abrechnung dieser Verfolgung");
  const gewartet = verfolgung.warteAufOffeneAbrechnungen();
  abrechnung.resolve();
  await gewartet;
  assert.equal(stand.abgerechnet, true, "das Warten der Verfolgung kehrt erst nach ihrer laufenden Abrechnung zurück");
});

test("Anrufe-Eingang: die MCP-Werkzeuge bekommen die Texterzeugung übergeben und laden den Eingang dafür höchstens als Typ", () => {
  const mcpDateien = quellenVon(MCP);
  const mitWert = importZiele(mcpDateien)
    .filter(({ von, nach, nurTyp }) => bausteinVon(von) === MCP && nach === EINGANG && !nurTyp)
    .map(({ von }) => von)
    .filter((von) => !MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE.includes(von));
  assert.deepEqual(
    mitWert,
    [],
    `außer ${MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE.join(" und ")} lädt keine Datei von mcp ${EINGANG} als Wert, so erzeugt keine ein eigenes Objekt der Texterzeugung; gefunden: ${mitWert.join(", ")}`,
  );
  const ohneUebergabe = importZiele(NUTZER_DER_TEXTERZEUGUNG_IN_MCP)
    .filter(({ nach, nurTyp }) => nach === EINGANG && !nurTyp)
    .map(({ von }) => von);
  assert.deepEqual(ohneUebergabe, [], `${NUTZER_DER_TEXTERZEUGUNG_IN_MCP.join(", ")} laden ${EINGANG} höchstens als Typ`);
});

test("Anrufe-Eingang: src/anrufe/texte-erzeugen.ts hat keine modulweite Map und kein modulweites Set, auch wenn die Regel für src/anrufe/** gilt", async () => {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfig: {
      files: ["src/anrufe/**/*.ts"],
      rules: { [REGEL_MODULWEITE_SAMMLUNG]: ["error", { bestand: BESTAND_MODULWEITE_SAMMLUNG }] },
    },
  });
  const [ergebnis] = await eslint.lintFiles([join(WURZEL, TEXTERZEUGUNG)]);
  const meldungen = ergebnis.messages
    .filter((meldung) => meldung.ruleId === REGEL_MODULWEITE_SAMMLUNG)
    .map((meldung) => `${TEXTERZEUGUNG}:${String(meldung.line)}`);
  assert.deepEqual(
    meldungen,
    [],
    `die laufenden Übersetzungen, Zusammenfassungen und Sperrzeiten leben im Objekt aus erzeugeTexte(), nicht auf Modulebene; gefunden: ${meldungen.join(", ")}`,
  );
});

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, srcImporte, zuordnung } from "../../tools/bausteine.mjs";
import { verstoesseAus } from "../../tools/pruefen.mjs";
import { echteKarte, KARTE } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const GROSSE_AUSGABE = 268_435_456;
const QUELLE = /^src\/.*\.[cm]?[jt]s$/;
const TEST = /\.test\.[cm]?[jt]s$|\.d\.ts$/;
const ERFUNDENER_ADAPTER = "src/telephony/adapters/telnyx/neu.ts";
const GESPERRTE_ELEVENLABS_DATEIEN = [
  "src/elevenlabs/convai.ts",
  "src/elevenlabs/outbound.js",
  "src/elevenlabs/outbound-vorspann.ts",
];
const ALTLAST_HOECHSTENS = [
  "abrechnung→anmeldung", "abrechnung→anrufe", "abrechnung→nummern", "abrechnung→selbstbedienung", "abrechnung→start",
  "anmeldung→abrechnung", "anmeldung→anrufe", "anmeldung→betrieb", "anmeldung→nummern", "anmeldung→selbstbedienung", "anmeldung→start",
  "basis→konfiguration", "basis→sperrdaten", "konfiguration→abrechnung", "konfiguration→anrufe", "konfiguration→start",
  "posteingang→anmeldung", "posteingang→anrufe", "selbstbedienung→betrieb", "selbstbedienung→nummern",
  "speicher→abrechnung", "speicher→anrufe", "texte→anrufe",
];
const FACHLOGIK_REGEL = "anrufe-fachlogik-ohne-aussenwelt";
const SPEICHER = "src/store.js";
const BEISPIELE_IM_BEFUND = 5;

const roh = echteKarte();
const karte = karteAus(roh);
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

function gitDateien(...pfade) {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...pfade], { cwd: WURZEL, encoding: "utf8" })
    .split("\0")
    .filter((pfad) => QUELLE.test(pfad) && !TEST.test(pfad));
}

const QUELLDATEIEN = gitDateien("src");
const ADAPTER = [...gitDateien("src/telephony/adapters"), ERFUNDENER_ADAPTER];

function bereichVon(pfad) {
  return zuordnung(karte, pfad).baustein;
}

function importeureAusserhalb(ordnerDesZiels) {
  return QUELLDATEIEN.filter((pfad) => !pfad.startsWith(ordnerDesZiels) && bereichVon(pfad)?.baustein !== "start");
}

function importeureAusAnderenBausteinen(baustein) {
  return QUELLDATEIEN.filter((pfad) => ![baustein, "start"].includes(bereichVon(pfad)?.baustein));
}

function ohneEingangsBefund(importeure, ziel) {
  return importeure.filter((von) => bausteinPruefung(karte, { dateien: [], importe: [{ von, nach: ziel }] }).eingaenge.length !== 1);
}

function beispiele(liste) {
  return `${liste.length} Importeure ohne Befund, etwa ${liste.slice(0, BEISPIELE_IM_BEFUND).join(", ")}`;
}

for (const adapter of ADAPTER) {
  test(`Karten-Prüfung: Import von ${adapter} von außerhalb src/telephony/ ist ein Befund in eingaenge`, () => {
    const offen = ohneEingangsBefund(importeureAusserhalb("src/telephony/"), adapter);
    assert.equal(offen.length, 0, `${adapter} muss von außerhalb src/telephony/ gesperrt sein: ${beispiele(offen)}`);
  });
}

for (const datei of GESPERRTE_ELEVENLABS_DATEIEN) {
  test(`Karten-Prüfung: Import von ${datei} aus einem anderen Baustein als elevenlabs ist ein Befund in eingaenge`, () => {
    const offen = ohneEingangsBefund(importeureAusAnderenBausteinen("elevenlabs"), datei);
    assert.equal(offen.length, 0, `${datei} muss für andere Bausteine als elevenlabs gesperrt sein: ${beispiele(offen)}`);
  });
}

test("Karten-Prüfung: src/anrufe/routen/voice.ts → convai.ts und der Nummern-Arbeiter → convai.ts sind rot", () => {
  const importe = [
    { von: "src/anrufe/routen/voice.ts", nach: "src/elevenlabs/convai.ts" },
    { von: "src/nummern/provisioning.ts", nach: "src/elevenlabs/convai.ts" },
  ];
  assert.equal(bausteinPruefung(karte, { dateien: [], importe }).eingaenge.length, 2, "beide Importe müssen einen Befund in eingaenge ergeben");
});

test("Karten-Prüfung: der Nummern-Arbeiter über die ElevenLabs-Registry und voice.ts über die Telefonie-Registry sind grün", () => {
  const importe = [
    { von: "src/nummern/provisioning.ts", nach: "src/elevenlabs/registry.ts" },
    { von: "src/anrufe/routen/voice.ts", nach: "src/telephony/registry.ts" },
  ];
  const befunde = bausteinPruefung(karte, { dateien: [], importe });
  assert.deepEqual([...befunde.eingaenge, ...befunde.richtung], []);
});

test("Karte: eine neue Datei unter src/telephony/adapters/ gehört ohne Eintrag zu telefonie", () => {
  assert.equal(bereichVon(ERFUNDENER_ADAPTER)?.baustein, "telefonie", "neue Adapter-Datei muss zum Bereich telefonie gehören");
});

function bereich(name) {
  return roh.bausteine.find((eintrag) => eintrag.baustein === name);
}

function eingaengeVon(name) {
  const eingaenge = bereich(name)?.eingaenge;
  return Array.isArray(eingaenge) ? eingaenge : [];
}

test("Karte: src/telephony/registry.ts ist Eingang von telefonie", () => {
  assert.ok(eingaengeVon("telefonie").includes("src/telephony/registry.ts"), "telefonie muss registry.ts als Eingang führen");
});

test("Karte: src/elevenlabs/registry.ts ist Eingang von elevenlabs, die Nummerndateien sind es nicht mehr", () => {
  const eingaenge = eingaengeVon("elevenlabs");
  assert.ok(eingaenge.includes("src/elevenlabs/registry.ts"), "elevenlabs muss registry.ts als Eingang führen");
  const nummerndateien = ["src/elevenlabs/nummern-port.ts", "src/elevenlabs/inbound-trunk-beleg.ts", "src/elevenlabs/nummern-registrierung.ts"];
  assert.deepEqual(eingaenge.filter((datei) => nummerndateien.includes(datei)), [], "Nummernregistrierung und Trunk-Beleg gehören zu nummern");
});

test("Karten-Prüfung: importiert eine Datei von kundenkonto einen Eingang von elevenlabs, ist das ein Befund in richtung", () => {
  const kundenkonto = QUELLDATEIEN.filter((pfad) => bereichVon(pfad)?.baustein === "kundenkonto");
  const eingaenge = eingaengeVon("elevenlabs");
  assert.ok(kundenkonto.length > 0 && eingaenge.length > 0, "ohne Dateien oder Eingänge prüft dieser Test nichts");
  const erlaubt = kundenkonto
    .flatMap((von) => eingaenge.map((nach) => ({ von, nach })))
    .filter((kante) => bausteinPruefung(karte, { dateien: [], importe: [kante] }).richtung.length !== 1)
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.equal(erlaubt.length, 0, `kundenkonto darf elevenlabs nicht nutzen, die Dienste kommen aus start: ${beispiele(erlaubt)}`);
});

test("Karte: keine Adapter-Datei gehört zu einem Bereich mit eingaenge alle", () => {
  const offen = ADAPTER.filter((pfad) => bereichVon(pfad)?.eingaenge === "alle");
  assert.deepEqual(offen, []);
});

test("Karte: keine Adapter-Datei und keine der drei ElevenLabs-Dateien ist Eingang eines Bereichs", () => {
  const gesperrt = new Set([...ADAPTER, ...GESPERRTE_ELEVENLABS_DATEIEN]);
  const offen = roh.bausteine.flatMap((eintrag) => eingaengeVon(eintrag.baustein).filter((datei) => gesperrt.has(datei)).map((datei) => `${eintrag.baustein}: ${datei}`));
  assert.deepEqual(offen, []);
});

let graph;

function echterGraph() {
  if (graph !== undefined) return graph;
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  graph = srcImporte(JSON.parse(lauf.stdout).modules);
  return graph;
}

test("Importgraph: keine Datei außerhalb src/telephony/ importiert eine Datei unter src/telephony/adapters/", () => {
  const offen = echterGraph()
    .filter(({ von, nach }) => !von.startsWith("src/telephony/") && nach.startsWith("src/telephony/adapters/"))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(offen, [], "Adapter dürfen nur innerhalb von src/telephony/ importiert werden");
});

test("Karten-Prüfung auf dem echten Importgraphen: 0 Befunde in zuordnung, javascript, eingaenge, richtung und altlast", () => {
  const befunde = bausteinPruefung(karte, { dateien: QUELLDATEIEN, importe: echterGraph() });
  const { zuordnung: zuordnungen, javascript, eingaenge, richtung, altlast } = befunde;
  assert.deepEqual({ zuordnung: zuordnungen, javascript, eingaenge, richtung, altlast }, { zuordnung: [], javascript: [], eingaenge: [], richtung: [], altlast: [] });
});

test("Karte: altlast bekommt kein neues Paar, und nummern → anrufe ist gestrichen", () => {
  const paare = roh.altlast.map(({ von, nach }) => `${von}→${nach}`);
  assert.deepEqual(paare.filter((eintrag) => !ALTLAST_HOECHSTENS.includes(eintrag)), [], "altlast darf nur Paare von vor der Teilung ohne nummern → anrufe enthalten");
  assert.equal(paare.includes("nummern→anrufe"), false, "das Altlast-Paar nummern → anrufe muss gestrichen sein");
});

function fachlogikVerstoesse(von) {
  const wurzel = mkdtempSync(join(tmpdir(), "teilung-fachlogik-"));
  ordner.push(wurzel);
  mkdirSync(join(wurzel, "tools"));
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(wurzel, ".dependency-cruiser.cjs"));
  copyFileSync(join(WURZEL, KARTE), join(wurzel, KARTE));
  symlinkSync(join(WURZEL, "node_modules"), join(wurzel, "node_modules"));
  const hoch = "../".repeat(dirname(von).split("/").length - 1);
  for (const [pfad, inhalt] of [[von, `import "${hoch}store.js";\n`], [SPEICHER, "export const x = 1;\n"]]) {
    mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
    writeFileSync(join(wurzel, pfad), inhalt);
  }
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: wurzel, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  return verstoesseAus(JSON.parse(lauf.stdout)).filter((eintrag) => eintrag.startsWith(`${FACHLOGIK_REGEL}: `));
}

for (const von of ["src/begriffe/directives.ts", "src/begriffe/stt-profile.ts", "src/elevenlabs/medienweg.ts", "src/anrufe/call-dedup.ts"]) {
  test(`Regel ${FACHLOGIK_REGEL} mit der echten Karte: ${von} → ${SPEICHER} ist ein Verstoß`, () => {
    assert.deepEqual(fachlogikVerstoesse(von), [`${FACHLOGIK_REGEL}: ${von} → ${SPEICHER}`]);
  });
}

test("Telefonie-Registry reicht SPEAK_OUTCOME, ASSIGNABLE_COST_RECORD_TYPES, escapeXml und TS_HEADER mit denselben Werten weiter", async () => {
  const registry = await import("../../src/telephony/registry.ts");
  assert.deepEqual(registry.SPEAK_OUTCOME, { NONE: "none", OK: "ok", FAILED: "failed" }, "registry.ts muss SPEAK_OUTCOME weiterreichen");
  assert.deepEqual(registry.ASSIGNABLE_COST_RECORD_TYPES, ["sip-trunking", "call-control", "speech-to-text", "text-to-speech", "recording", "ai-voice-assistant"]);
  assert.equal(registry.TS_HEADER, "telnyx-timestamp");
  assert.equal(typeof registry.escapeXml, "function", "registry.ts muss escapeXml weiterreichen");
  assert.equal(registry.escapeXml(`<a & "b" 'c'>`), "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;");
});

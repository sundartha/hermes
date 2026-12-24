import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, srcImporte, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const SPRACHAGENT = "elevenlabs";
const EINGANG = "src/elevenlabs/registry.ts";
const KIND_FRIST_MS = 120_000;
const GROSSE_AUSGABE = 268_435_456;

const FRUEHERE_SPRACHAUSGABE = "src/tts";
const SPRACHAUSGABE = ["ablage-bis-freigabe", "directive-synth", "store", "synth"].map((name) => `src/elevenlabs/tts/${name}.ts`);
const SPRACHDIENSTE = ["createTtsStore", "fetchPrecallBriefing", "makeAblageBisFreigabe", "makeDirectiveSynth", "summarizeCall"];
const FRUEHERER_ORT_VON_LLM_UND_RECHERCHE = ["src/llm", "src/research", "src/llm.js", "src/claude.js", "src/precall-briefing.js"];
const LLM_UND_RECHERCHE = [
  "src/elevenlabs/claude.js",
  "src/elevenlabs/llm/client.js",
  "src/elevenlabs/llm/registry.ts",
  "src/elevenlabs/precall-briefing.js",
  "src/elevenlabs/research/registry.ts",
];
const NUR_VON_INNEN = [
  "src/elevenlabs/elevenlabs-agent-config.ts",
  "src/elevenlabs/sprechtext.ts",
  "src/elevenlabs/stimme-festlegen.ts",
  "src/elevenlabs/sprachdienste.ts",
  ...SPRACHAUSGABE,
];
const VON_AUSSEN = ["src/anrufe/routen/voice.ts", "src/anrufe/vorspann-ablauf.ts"];
const BELEG_SKRIPT_ZUR_SPRACHAUSGABE = "scripts/iel-geheimnisse-belege.mjs → src/elevenlabs/tts/synth.ts";

const INNERE_DATEIEN = [
  "src/elevenlabs/anrufstart-auftrag.ts",
  "src/elevenlabs/anrufstart-messung.ts",
  "src/elevenlabs/call-locale.ts",
  "src/elevenlabs/claude.js",
  "src/elevenlabs/inbound-initiation.ts",
  "src/elevenlabs/inbound-sip-uri.ts",
  "src/elevenlabs/llm/client.js",
  "src/elevenlabs/llm/registry.ts",
  "src/elevenlabs/nachlauf-politik.ts",
  "src/elevenlabs/precall-briefing.js",
  "src/elevenlabs/research/registry.ts",
  "src/elevenlabs/tenant-tool-token.ts",
  "src/elevenlabs/vorspann-erzeugen.ts",
  "src/elevenlabs/vorspann-pruefung.ts",
];
const ANRUF_DATEIEN = ["src/anrufe/routen/webhooks-elevenlabs-init.ts", "src/anrufe/vorspann-ablauf.ts"];

const NAMEN_AUS_DEM_EINGANG = /\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'][^"']*elevenlabs\/registry\.ts["']/g;

const roh = echteKarte();
const karte = karteAus(roh);
const sprachagent = roh.bausteine.find((eintrag) => eintrag.baustein === SPRACHAGENT);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

const keinEingangZeilen = (von, nach) =>
  bausteinPruefung(karte, { dateien: [], importe: [{ von, nach }] }).eingaenge.filter((zeile) =>
    zeile.includes(`${nach} ist kein Eingang von ${SPRACHAGENT}`),
  );

let kantenVonAussen;

function kantenAus(ordner) {
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    [ordner, "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  return JSON.parse(ausgabe).modules.flatMap(({ source, dependencies }) => dependencies.map(({ resolved }) => ({ von: source, nach: resolved })));
}

function importeVonAussen() {
  if (kantenVonAussen !== undefined) return kantenVonAussen;
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  kantenVonAussen = srcImporte(JSON.parse(ausgabe).modules).filter(
    ({ von, nach }) => bausteinVon(nach) === SPRACHAGENT && bausteinVon(von) !== SPRACHAGENT,
  );
  return kantenVonAussen;
}

function importierterName(eintrag) {
  const [name] = eintrag.trim().split(/\s+as\s+/);
  return name.replace(/^type\s+/, "");
}

function namenAusDemEingang(datei) {
  const text = readFileSync(join(WURZEL, datei), "utf8");
  const listen = [...text.matchAll(NAMEN_AUS_DEM_EINGANG)].map(([, liste]) => liste.split(","));
  return listen.flat().map(importierterName);
}

test("Sprachagent-Eingang: eingaenge von elevenlabs nennt genau registry.ts", () => {
  assert.deepEqual(sprachagent.eingaenge, [EINGANG], `von außen führt nur ${EINGANG} zum Sprachagenten`);
});

for (const nach of NUR_VON_INNEN) {
  test(`Sprachagent-Eingang: importiert eine Datei außerhalb des Sprachagenten ${nach}, meldet die Prüfung genau einen Befund mit registry.ts als Weg`, () => {
    for (const von of VON_AUSSEN) {
      const zeilen = keinEingangZeilen(von, nach);
      assert.equal(zeilen.length, 1, `${von} → ${nach} muss genau einen Befund „ist kein Eingang von ${SPRACHAGENT}“ ergeben`);
      assert.ok(zeilen[0].includes(`(etwa ${EINGANG};`), `der Befund nennt ${EINGANG} als einzigen Weg: ${zeilen[0]}`);
    }
  });
}

test("Sprachagent-Eingang: die Sprachausgabe liegt unter src/elevenlabs/tts/, src/tts/ gibt es nicht mehr", () => {
  assert.equal(existsSync(join(WURZEL, FRUEHERE_SPRACHAUSGABE)), false, `${FRUEHERE_SPRACHAUSGABE}/ liegt noch am früheren Ort, auch keine Weiterleitung ist erlaubt`);
  for (const pfad of SPRACHAUSGABE) {
    assert.ok(existsSync(join(WURZEL, pfad)), `${pfad} fehlt am neuen Ort`);
    assert.equal(bausteinVon(pfad), SPRACHAGENT, `${pfad} gehört zu ${SPRACHAGENT}`);
  }
});

test("Sprachagent-Eingang: Sprachmodell und Recherche liegen unter src/elevenlabs/, am früheren Ort liegt nichts mehr, auch keine Weiterleitung", () => {
  const geblieben = FRUEHERER_ORT_VON_LLM_UND_RECHERCHE.filter((pfad) => existsSync(join(WURZEL, pfad)));
  const fehlend = LLM_UND_RECHERCHE.filter((pfad) => !existsSync(join(WURZEL, pfad)));
  assert.deepEqual({ geblieben, fehlend }, { geblieben: [], fehlend: [] }, "Sprachmodell und Recherche gehören zum Sprachagenten und liegen nur in seinem Ordner");
});

test("Sprachagent-Eingang: zum Sprachagenten gehört in tools/bausteine.json genau der Ordner src/elevenlabs/", () => {
  assert.deepEqual(sprachagent.quellen, ["src/elevenlabs/"], "alles vom Sprachagenten liegt in einem Ordner, die Karte braucht keine weiteren Pfade");
});

test("Sprachagent-Eingang: ladeSprachdienste() aus registry.ts liefert genau Sprachausgabe, Ablage, Zusammenfassung und Vorab-Briefing", async () => {
  const { ladeSprachdienste } = await import("../../src/elevenlabs/registry.ts");
  assert.equal(typeof ladeSprachdienste, "function", `${EINGANG} reicht ladeSprachdienste weiter`);
  const dienste = await ladeSprachdienste();
  assert.deepEqual(Object.keys(dienste).toSorted(), SPRACHDIENSTE, "die Sprachdienste sind genau diese fünf");
  for (const name of SPRACHDIENSTE) assert.equal(typeof dienste[name], "function", name);
});

test("Sprachagent-Eingang: unter scripts/ erreicht nur das Beleg-Skript die Sprachausgabe direkt, und nur synth.ts", () => {
  const direkt = kantenAus("scripts")
    .filter(({ von, nach }) => von.startsWith("scripts/") && nach.startsWith("src/elevenlabs/tts/"))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual([...new Set(direkt)], [BELEG_SKRIPT_ZUR_SPRACHAUSGABE], "Skripte importieren direkt, aber nur dieses eine erreicht die Sprachausgabe");
});

for (const nach of INNERE_DATEIEN) {
  test(`Sprachagent-Eingang: importiert der Anrufablauf ${nach} direkt, ist die Prüfung rot`, () => {
    for (const von of ANRUF_DATEIEN) {
      const zeilen = keinEingangZeilen(von, nach);
      assert.equal(zeilen.length, 1, `${von} → ${nach} muss genau einen Befund „ist kein Eingang von ${SPRACHAGENT}“ ergeben, der Weg ist ${EINGANG}`);
    }
  });
}

test("Sprachagent-Eingang: ein Import von registry.ts aus dem Anrufablauf ist erlaubt", () => {
  for (const von of ANRUF_DATEIEN) {
    const befunde = bausteinPruefung(karte, { dateien: [], importe: [{ von, nach: EINGANG }] });
    assert.deepEqual([...befunde.eingaenge, ...befunde.richtung], [], `${von} → ${EINGANG} ist der erlaubte Weg`);
  }
});

test("Sprachagent-Eingang: unter src/ importiert von außen alles nur registry.ts, auch Typen, ohne Ausnahme", () => {
  const kanten = importeVonAussen();
  assert.ok(kanten.some(({ nach }) => nach === EINGANG), `niemand importiert ${EINGANG}, dann prüft dieser Test nichts`);
  const vorbei = kanten.filter(({ nach }) => nach !== EINGANG).map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(
    [...new Set(vorbei)].toSorted(),
    [],
    `wer etwas vom Sprachagenten braucht, importiert ${EINGANG}; hier stehen alle Importe daran vorbei`,
  );
});

test("Sprachagent-Eingang: registry.ts reicht nur Namen weiter, die unter src/ außerhalb des Sprachagenten jemand importiert", async () => {
  const eingang = await import("../../src/elevenlabs/registry.ts");
  const nutzer = [...new Set(importeVonAussen().filter(({ nach }) => nach === EINGANG).map(({ von }) => von))];
  const gebraucht = new Set(nutzer.flatMap(namenAusDemEingang));
  const ungenutzt = Object.keys(eingang).filter((name) => !gebraucht.has(name));
  assert.deepEqual(ungenutzt, [], `diese Namen braucht außerhalb niemand, ${EINGANG} reicht sie nicht weiter: ${ungenutzt.join(", ")}`);
});

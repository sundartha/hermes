import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

const SPRACHAUSGABE = "src/tts/directive-synth.ts";
const NUR_FUER_DIE_SPRACHAUSGABE = [
  "src/elevenlabs/elevenlabs-agent-config.ts",
  "src/elevenlabs/sprechtext.ts",
  "src/elevenlabs/stimme-festlegen.ts",
];

const INNERE_DATEIEN = [
  "src/elevenlabs/anrufstart-auftrag.ts",
  "src/elevenlabs/anrufstart-messung.ts",
  "src/elevenlabs/call-locale.ts",
  "src/elevenlabs/inbound-initiation.ts",
  "src/elevenlabs/inbound-sip-uri.ts",
  "src/elevenlabs/nachlauf-politik.ts",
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

test("Sprachagent-Eingang: eingaenge von elevenlabs nennt nur registry.ts und die drei Dateien, die die Sprachausgabe noch braucht", () => {
  assert.deepEqual(
    sprachagent.eingaenge.toSorted(),
    [EINGANG, ...NUR_FUER_DIE_SPRACHAUSGABE].toSorted(),
    `von außen führt nur ${EINGANG} zum Sprachagenten, dazu vorerst die drei Dateien für ${SPRACHAUSGABE}`,
  );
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

test("Sprachagent-Eingang: unter src/ importiert von außen alles nur registry.ts, auch Typen, einzige Ausnahme ist die Sprachausgabe", () => {
  const kanten = importeVonAussen();
  assert.ok(kanten.some(({ nach }) => nach === EINGANG), `niemand importiert ${EINGANG}, dann prüft dieser Test nichts`);
  const vorbei = kanten.filter(({ nach }) => nach !== EINGANG).map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(
    [...new Set(vorbei)].toSorted(),
    NUR_FUER_DIE_SPRACHAUSGABE.map((nach) => `${SPRACHAUSGABE} → ${nach}`),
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

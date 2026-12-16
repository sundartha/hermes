import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const karte = karteAus(echteKarte());
const BEREICHE = new Set(["anrufe", "telefonie", "elevenlabs"]);

const GROSS = "über 200 Zeilen: eigenes Häppchen, nicht im Häppchen 2 von #3412";
const FOLGE = "Umstellung folgt als eigenes TS-Paket, Häppchen 2 von #3412 bleibt unter 200 Zeilen";

const WARTELISTE = {
  "src/claude.js": GROSS,
  "src/elevenlabs/outbound.js": GROSS,
  "src/llm.js": GROSS,
  "src/precall-briefing.js": GROSS,
  "src/research/adapters/exa-search.js": FOLGE,
  "src/telephony/adapters/telnyx/config-read.js": FOLGE,
  "src/telephony/adapters/telnyx/messaging.js": FOLGE,
  "src/telephony/adapters/telnyx/numbers.js": FOLGE,
  "src/telephony/adapters/telnyx/voice.js": GROSS,
  "src/telephony/adapters/telnyx/webhook-events.js": FOLGE,
};

function dateienDesBereichs() {
  return execFileSync("git", ["ls-files", "src"], { cwd: WURZEL, encoding: "utf8" })
    .split("\n")
    .filter((pfad) => BEREICHE.has(zuordnung(karte, pfad).baustein?.baustein));
}

test("Bereich anrufe: jede JavaScript-Datei steht mit Grund auf der Warteliste", () => {
  const abweichungen = dateienDesBereichs().filter((pfad) => /\.(js|mjs|cjs)$/.test(pfad));
  assert.deepEqual(abweichungen.toSorted(), Object.keys(WARTELISTE).toSorted());
});

test("Bereich anrufe: die umgestellten Dateien sind .ts", () => {
  const dateien = dateienDesBereichs();
  assert.ok(dateien.includes("src/telephony/call-control-ereignis.ts"));
  assert.ok(dateien.includes("src/telephony/ausgabenwarnung.ts"));
});

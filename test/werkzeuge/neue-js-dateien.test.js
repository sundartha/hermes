import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const KARTE = "tools/bausteine.json";
const NEUE_DATEI = "src/betrieb/routen/neue-probe.js";
const JS = /\.js$/;

function roh() {
  return JSON.parse(readFileSync(join(WURZEL, KARTE), "utf8"));
}

function quelldateien() {
  const ausgabe = spawnSync("git", ["ls-files", "-z", "src"], { cwd: WURZEL, encoding: "utf8" }).stdout;
  return ausgabe.split("\0").filter((pfad) => /\.[jt]s$/.test(pfad) && !/\.d\.ts$/.test(pfad) && existsSync(join(WURZEL, pfad)));
}

function pruefe(rohKarte, dateien) {
  return bausteinPruefung(karteAus(rohKarte), { dateien, importe: [] });
}

test("eine neue .js-Datei unter src/ lässt die Prüfung rot werden und sagt, in welchen Ordner sie als .ts gehört", () => {
  const { javascript } = pruefe(roh(), [...quelldateien(), NEUE_DATEI]);
  assert.equal(javascript.length, 1);
  assert.ok(javascript[0].includes(NEUE_DATEI));
  assert.match(javascript[0], /neue Dateien nur \.ts/);
  assert.match(javascript[0], /als \.ts in den Ordner des Bausteins/);
  assert.match(javascript[0], /tools\/bausteine\.json/);
});

test("ein Listeneintrag ohne Datei lässt die Prüfung rot werden und sagt, dass er aus der Liste zu streichen ist", () => {
  const verwaist = "src/betrieb/routen/gibt-es-nicht.js";
  const karte = { ...roh(), javascriptBestand: [...roh().javascriptBestand, verwaist] };
  const { javascript } = pruefe(karte, quelldateien());
  assert.equal(javascript.length, 1);
  assert.ok(javascript[0].includes(verwaist));
  assert.match(javascript[0], /aus der Liste streichen/);
});

test("eine aus der Liste gestrichene und nach .ts umbenannte Datei lässt die Prüfung grün", () => {
  const umbenannt = "src/server.js";
  const karte = { ...roh(), javascriptBestand: roh().javascriptBestand.filter((pfad) => pfad !== umbenannt) };
  const dateien = quelldateien().map((pfad) => (pfad === umbenannt ? umbenannt.replace(JS, ".ts") : pfad));
  assert.deepEqual(pruefe(karte, dateien).javascript, []);
});

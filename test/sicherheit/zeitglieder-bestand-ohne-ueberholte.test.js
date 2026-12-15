import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const ZEITGLIEDER_BESTAND = "tools/basis/zeitglieder-bestand.json";
const ECHTE_WARTEZEITEN = "tools/basis/echte-wartezeiten.json";
const ZEITGLIED = /\bsetTimeout\b|\bsetInterval\b|["']node:timers(?:\/promises)?["']|["']timers(?:\/promises)?["']|\bAtomics\.wait\b/;
const ENDSTAND_ECHTE_WARTEZEITEN = [
  "test/gemeinsam/elternwaechter.mjs",
  "test/gemeinsam/lebenszeichen-prueft-event-loop-und-datenbank.test.js",
];

function leseListe(datei) {
  return JSON.parse(readFileSync(resolve(WURZEL, datei), "utf8"));
}

function ueberholt(datei) {
  const pfad = resolve(WURZEL, datei);
  return !existsSync(pfad) || !ZEITGLIED.test(readFileSync(pfad, "utf8"));
}

test("zeitglieder-bestand-ohne-ueberholte: jede Datei im Bestand existiert und enthält noch ein Zeitglied", () => {
  const eintraege = Object.keys(leseListe(ZEITGLIEDER_BESTAND));
  assert.ok(eintraege.length > 0);
  assert.deepEqual(
    eintraege.filter((datei) => ueberholt(datei)),
    [],
    "der Zeitglieder-Bestand nennt nur Dateien, die es gibt und die noch setTimeout, setInterval, node:timers oder Atomics.wait enthalten",
  );
});

test("zeitglieder-bestand-ohne-ueberholte: echte Wartezeiten behalten nur Elternwächter und Lebenszeichen-Test", () => {
  assert.deepEqual(
    leseListe(ECHTE_WARTEZEITEN),
    ENDSTAND_ECHTE_WARTEZEITEN,
    "die Liste der echten Wartezeiten enthält genau den Elternwächter und den Lebenszeichen-Test",
  );
});

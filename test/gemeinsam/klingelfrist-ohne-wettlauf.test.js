import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";

const WURZEL = new URL("../", import.meta.url);
const KONFIG_TABELLEN = ["anrufe/vorspann-klingelfrist-takt.test.js", "gemeinsam/konfiguration-umgebungswerte.test.js"];
const FRIST_MIN_MS = 1000;
const SCHLUESSEL = ["VORSPANN", "KLINGEL", "FRIST", "MS"].join("_");
const FRIST_WERT = new RegExp(`${SCHLUESSEL}"?:\\s*(?:String\\()?"?(\\d+)`, "g");
const HTTP_AUFRUF = /\b(legeAnruf|mcpPost|abrufMitFrist|fetch)\(/;

async function testdateien(ordner) {
  const eintraege = await readdir(ordner, { withFileTypes: true });
  const gefunden = await Promise.all(
    eintraege.map(async (eintrag) => {
      const pfad = new URL(eintrag.name + (eintrag.isDirectory() ? "/" : ""), ordner);
      return eintrag.isDirectory() ? testdateien(pfad) : [pfad];
    }),
  );
  return gefunden.flat().filter((pfad) => pfad.pathname.endsWith(".test.js"));
}

test("7045: kein Test setzt die Klingelfrist unter 1000 ms und ruft im selben Test per HTTP an", async () => {
  const verstoesse = [];
  for (const pfad of await testdateien(WURZEL)) {
    const name = pfad.pathname.slice(WURZEL.pathname.length);
    if (KONFIG_TABELLEN.includes(name)) continue;
    const text = await readFile(pfad, "utf8");
    if (!HTTP_AUFRUF.test(text)) continue;
    for (const treffer of text.matchAll(FRIST_WERT)) {
      if (Number(treffer[1]) < FRIST_MIN_MS) verstoesse.push(`${name}: ${treffer[0]}`);
    }
  }
  assert.deepEqual(verstoesse, []);
});

test("7045: die Prüfung erkennt eine zu kurze Frist und lässt 1000 ms zu", () => {
  const werte = (zeile) => [...zeile.matchAll(FRIST_WERT)].map((treffer) => Number(treffer[1]));
  assert.deepEqual(werte(`${SCHLUESSEL}: "999",`), [999]);
  assert.deepEqual(werte(`${SCHLUESSEL}: String(250),`), [250]);
  assert.deepEqual(werte(`${SCHLUESSEL}: "1000",`), [1000]);
});

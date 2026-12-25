import assert from "node:assert/strict";
import { test } from "node:test";

import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const ZEITGRENZE_MS = 120_000;
const ERGEBNIS_ZEILE = "ERGEBNIS ";

const AUFRUFE = [
  ["getCall", 'fassade.getCall("x")'],
  ["newId", 'fassade.newId("x")'],
  ["leitungsplaetze.belegung", "fassade.leitungsplaetze.belegung()"],
  [
    "leitungsplaetze.pruefenAusgehend",
    'fassade.leitungsplaetze.pruefenAusgehend({ tenantId: "t", weg: fassade.ANBIETER.ELEVENLABS, hoechstzahlKunde: fassade.AUSGEHEND_JE_KUNDE })',
  ],
  ["anrufstartMarker.lies", 'fassade.anrufstartMarker.lies("x")'],
  ["vorspannZustand.lade", 'fassade.vorspannZustand.lade({ tenantId: "t", callId: "x" })'],
  ["konsultPlaetze.offenJeAnruf", 'fassade.konsultPlaetze.offenJeAnruf("x")'],
  ["speicherBereiche(fassade).ausfall.offeneAusfallZustand", "fassade.speicherBereiche(fassade).ausfall.offeneAusfallZustand()"],
];

function kindCode(aufruf) {
  return `const fassade = await import("./src/store.js");
let ergebnis;
try {
  const wert = await ${aufruf};
  ergebnis = { wert: wert === undefined ? "undefined" : wert };
} catch (fehler) {
  ergebnis = { fehler: String(fehler?.message ?? fehler) };
}
console.log(${JSON.stringify(ERGEBNIS_ZEILE)} + JSON.stringify(ergebnis));
process.exit(0);`;
}

async function rufeVorDemOeffnenAuf(name, aufruf) {
  const lauf = await skriptLauf(`Aufruf von ${name}`, [process.execPath, "--input-type=module", "-e", kindCode(aufruf)], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, DATA_DIR: tempDataDir() }),
  });
  const zeile = lauf.stdout.split("\n").find((eintrag) => eintrag.startsWith(ERGEBNIS_ZEILE));
  assert.ok(zeile, `kein Ergebnis aus dem Kindprozess:\n${lauf.ausgabe}`);
  return JSON.parse(zeile.slice(ERGEBNIS_ZEILE.length));
}

for (const [name, aufruf] of AUFRUFE) {
  test(`Fassade vor oeffneSpeicher(): ${name} wirft einen Fehler, der oeffneSpeicher nennt, statt einen Wert zu liefern`, { timeout: ZEITGRENZE_MS }, async () => {
    const ergebnis = await rufeVorDemOeffnenAuf(name, aufruf);
    assert.match(
      ergebnis.fehler ?? "",
      /oeffneSpeicher/,
      `erwartet: ${name} vor dem Oeffnen wirft mit Hinweis auf oeffneSpeicher, erhalten: ${JSON.stringify(ergebnis)}`,
    );
  });
}

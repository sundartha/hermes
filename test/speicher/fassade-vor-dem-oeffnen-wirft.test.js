import assert from "node:assert/strict";
import { test } from "node:test";

import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const ZEITGRENZE_MS = 120_000;
const ERGEBNIS_ZEILE = "ERGEBNIS ";

const AUFRUFE = [
  ["anrufdaten.leseCall", 'anrufdaten.leseCall("x")'],
  ["newId", 'fassade.newId("x")'],
  ["leitungsplaetze.belegung", "fassade.leitungsplaetze.belegung()"],
  [
    "leitungsplaetze.pruefenAusgehend",
    'fassade.leitungsplaetze.pruefenAusgehend({ tenantId: "t", weg: fassade.ANBIETER.ELEVENLABS, hoechstzahlKunde: fassade.AUSGEHEND_JE_KUNDE })',
  ],
  ["anrufstartMarker.lies", 'anrufedaten.anrufstartMarker.lies("x")'],
  ["vorspannZustand.lade", 'anrufedaten.vorspannZustand.lade({ tenantId: "t", callId: "x" })'],
  ["speicherBereiche(fassade).ausfall.offeneMarkerListe", "fassade.speicherBereiche(fassade).ausfall.offeneMarkerListe()"],
];

const KIND_CODE = `const fassade = await import("./src/store/eingang.js");
const { anrufdaten } = await import("./src/anrufdaten/eingang.ts");
const { anrufedaten } = await import("./src/anrufe/eingang.ts");
const aufrufe = {
${AUFRUFE.map(([name, aufruf]) => `  ${JSON.stringify(name)}: () => ${aufruf},`).join("\n")}
};
const ergebnisse = {};
for (const [name, rufeAuf] of Object.entries(aufrufe)) {
  try {
    const wert = await rufeAuf();
    ergebnisse[name] = { wert: wert === undefined ? "undefined" : wert };
  } catch (fehler) {
    ergebnisse[name] = { fehler: String(fehler?.message ?? fehler) };
  }
}
console.log(${JSON.stringify(ERGEBNIS_ZEILE)} + JSON.stringify(ergebnisse));
process.exit(0);`;

async function rufeAlleVorDemOeffnenAuf() {
  const lauf = await skriptLauf("Aufrufe der Fassade vor dem Oeffnen", [process.execPath, "--input-type=module", "-e", KIND_CODE], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, DATA_DIR: tempDataDir() }),
  });
  const zeile = lauf.stdout.split("\n").find((eintrag) => eintrag.startsWith(ERGEBNIS_ZEILE));
  assert.ok(zeile, `kein Ergebnis aus dem Kindprozess:\n${lauf.ausgabe}`);
  return JSON.parse(zeile.slice(ERGEBNIS_ZEILE.length));
}

test("Fassade vor oeffneSpeicher()", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ergebnisse = await rufeAlleVorDemOeffnenAuf();
  for (const [name] of AUFRUFE) {
    await t.test(`${name} wirft einen Fehler, der oeffneSpeicher nennt, statt einen Wert zu liefern`, () => {
      assert.match(
        ergebnisse[name].fehler ?? "",
        /oeffneSpeicher/,
        `erwartet: ${name} vor dem Oeffnen wirft mit Hinweis auf oeffneSpeicher, erhalten: ${JSON.stringify(ergebnisse[name])}`,
      );
    });
  }
});

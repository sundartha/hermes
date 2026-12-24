import { test } from "node:test";
import assert from "node:assert/strict";
import { bewerteAbschaltung } from "../../scripts/ausfallproben/proben/deploy-bei-anruf.mjs";

const SCHWELLE = { beendetMs: 8000 };
const GESCHRIEBEN = "[shutdown] Signal SIGTERM\n[shutdown] Alle Schreibvorgänge abgeschlossen\n";

const FAELLE = [
  ["Exit 0, Abschlusszeile, 7000 ms: gut", { exitCode: 0, text: GESCHRIEBEN, dauerMs: 7000 }, null],
  ["Exit 0 genau an der Frist: gut", { exitCode: 0, text: GESCHRIEBEN, dauerMs: 8000 }, null],
  [
    "eine Millisekunde nach der Frist: rot",
    { exitCode: 0, text: GESCHRIEBEN, dauerMs: 8001 },
    "Hermes beendete sich nicht binnen 8000 ms nach SIGTERM",
  ],
  [
    "nicht beendet: rot",
    { exitCode: null, text: GESCHRIEBEN, dauerMs: null },
    "Hermes beendete sich nicht binnen 8000 ms nach SIGTERM",
  ],
  [
    "Exit 1 (Gesamtfrist abgelaufen): rot",
    { exitCode: 1, text: GESCHRIEBEN, dauerMs: 8000 },
    "Hermes beendete sich nicht mit Exit 0",
  ],
  [
    "Exit 0 ohne Abschlusszeile: rot",
    { exitCode: 0, text: "[shutdown] Signal SIGTERM\n", dauerMs: 100 },
    "Die Zeile mit den abgeschlossenen Schreibvorgängen fehlt",
  ],
  [
    "Schreibvorgang fehlgeschlagen: rot",
    {
      exitCode: 0,
      text: "[shutdown] Schreibvorgang FEHLGESCHLAGEN - Datenverlust moeglich: x\n",
      dauerMs: 100,
    },
    "Die Zeile mit den abgeschlossenen Schreibvorgängen fehlt",
  ],
];

for (const [name, eingabe, grund] of FAELLE) {
  test(`deploy-bei-anruf: ${name}`, () => {
    assert.equal(bewerteAbschaltung({ ...eingabe, schwelle: SCHWELLE }), grund);
  });
}

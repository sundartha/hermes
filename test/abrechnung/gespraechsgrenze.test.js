import assert from "node:assert/strict";
import { test } from "node:test";

import { gespraechsgrenzeS } from "../../src/billing/restminuten.ts";

const TABELLE = [
  { wer: "Ein Kunde", betreiber: false, restminuten: 12, minutenfaktor: 1, sekunden: 720 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 12, minutenfaktor: 5, sekunden: 120 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 119, minutenfaktor: 1, sekunden: 7140 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 120, minutenfaktor: 1, sekunden: 7200 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 121, minutenfaktor: 1, sekunden: 7200 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 500, minutenfaktor: 1, sekunden: 7200 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 4, minutenfaktor: 5, sekunden: 0 },
  { wer: "Ein Kunde", betreiber: false, restminuten: 0, minutenfaktor: 1, sekunden: 0 },
  { wer: "Der Betreiber", betreiber: true, restminuten: 0, minutenfaktor: 1, sekunden: 7200 },
  { wer: "Der Betreiber", betreiber: true, restminuten: 12, minutenfaktor: 5, sekunden: 7200 },
];

for (const { wer, betreiber, restminuten, minutenfaktor, sekunden } of TABELLE)
  test(`${wer} mit ${restminuten} Restminuten darf zu einem Ziel mit Faktor ${minutenfaktor} höchstens ${sekunden} Sekunden sprechen`, () => {
    assert.equal(gespraechsgrenzeS({ betreiber, restminuten, minutenfaktor }), sekunden);
  });

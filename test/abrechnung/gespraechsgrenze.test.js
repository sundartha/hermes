import assert from "node:assert/strict";
import { test } from "node:test";

import { gespraechsgrenzeS, hoechstminuten } from "../../src/billing/restminuten.ts";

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

const HOECHSTMINUTEN = [
  { wer: "Ein Kunde", stand: "vor dem Abheben", gespeichertS: null, betreiber: false, restminuten: 30, minutenfaktor: 3, minuten: 10 },
  { wer: "Ein Kunde", stand: "vor dem Abheben", gespeichertS: null, betreiber: false, restminuten: 30, minutenfaktor: 1, minuten: 30 },
  { wer: "Ein Kunde", stand: "vor dem Abheben", gespeichertS: null, betreiber: false, restminuten: 10, minutenfaktor: 3, minuten: 3 },
  { wer: "Ein Kunde", stand: "vor dem Abheben", gespeichertS: null, betreiber: false, restminuten: 5, minutenfaktor: 5, minuten: 1 },
  { wer: "Ein Kunde", stand: "vor dem Abheben", gespeichertS: null, betreiber: false, restminuten: 500, minutenfaktor: 1, minuten: 120 },
  { wer: "Ein Kunde", stand: "mit 600 beim Abheben gespeicherten Sekunden", gespeichertS: 600, betreiber: false, restminuten: 24, minutenfaktor: 3, minuten: 10 },
  { wer: "Der Betreiber", stand: "vor dem Abheben", gespeichertS: null, betreiber: true, restminuten: 0, minutenfaktor: 1, minuten: 120 },
];

for (const { wer, stand, gespeichertS, betreiber, restminuten, minutenfaktor, minuten } of HOECHSTMINUTEN)
  test(`${wer} mit ${restminuten} Restminuten und Faktor ${minutenfaktor} erfährt ${stand}: der Anruf kann höchstens ${minuten} Minuten dauern`, () => {
    assert.equal(hoechstminuten({ gespeichertS, betreiber, restminuten, minutenfaktor }), minuten);
  });

import assert from "node:assert/strict";
import { test } from "node:test";

import { anschluss, engereFrist } from "../../src/db/arbeitsschritt-regeln.ts";

const FAELLE = [
  { fall: "ohne offenen Schritt beginnt ein Aufruf fuer Kunde A eine neue Transaktion", offen: null, kunde: "A", ergebnis: { art: "neu", kunde: "A" } },
  { fall: "ohne offenen Schritt beginnt ein Aufruf ohne Kunde eine neue Transaktion", offen: null, kunde: null, ergebnis: { art: "neu", kunde: null } },
  { fall: "im Schritt von Kunde A schliesst sich ein Aufruf fuer Kunde A an", offen: { kunde: "A" }, kunde: "A", ergebnis: { art: "anschliessen", kunde: "A" } },
  { fall: "im Schritt von Kunde A schliesst sich ein Aufruf ohne Kunde an, und A gilt weiter", offen: { kunde: "A" }, kunde: null, ergebnis: { art: "anschliessen", kunde: "A" } },
  { fall: "in einem Schritt ohne Kunde schliesst sich ein Aufruf fuer Kunde A an, und A gilt ab jetzt", offen: { kunde: null }, kunde: "A", ergebnis: { art: "anschliessen", kunde: "A" } },
  { fall: "im Schritt von Kunde A ist ein Aufruf fuer Kunde B verboten, und A gilt weiter", offen: { kunde: "A" }, kunde: "B", ergebnis: { art: "fremder Kunde", kunde: "A" } },
];

for (const { fall, offen, kunde, ergebnis } of FAELLE) {
  test(fall, () => {
    assert.deepEqual(anschluss({ offen, kunde }), ergebnis);
  });
}

const KEINE_FRIST = 0;
const FRISTEN = [
  { fall: "ohne bestehende Grenze gilt die gewuenschte", bestehend: KEINE_FRIST, gewuenscht: 5000, ergebnis: 5000 },
  { fall: "eine engere bestehende Grenze wird nicht gelockert", bestehend: 2000, gewuenscht: 5000, ergebnis: 2000 },
  { fall: "eine weitere bestehende Grenze wird enger", bestehend: 5000, gewuenscht: 2000, ergebnis: 2000 },
];

for (const { fall, bestehend, gewuenscht, ergebnis } of FRISTEN) {
  test(`Zeitgrenze im Arbeitsschritt: ${fall}`, () => {
    assert.equal(engereFrist(bestehend, gewuenscht), ergebnis);
  });
}

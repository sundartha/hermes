import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { maskiereLogText } from "../../src/sperrdaten/eingang.ts";
import { kennzahlenTakt } from "../../src/store/eingang.js";
import {
  KENNZAHLEN_PASSWORT_SONDERZEICHEN,
  KENNZAHLEN_PASSWORT_SONDERZEICHEN_KODIERT,
  KENNZAHLEN_PASSWORT_UNZERLEGBAR_DEKODIERT,
  KENNZAHLEN_PASSWORT_UNZERLEGBAR_KODIERT,
} from "./erfundene-geheimnisse.js";

const FAELLE = [
  {
    fall: "S29: Passwort mit Sonderzeichen",
    adresse: `postgres://kennzahlen_leser:${KENNZAHLEN_PASSWORT_SONDERZEICHEN_KODIERT}@127.0.0.1:1/hermes`,
    kodiert: KENNZAHLEN_PASSWORT_SONDERZEICHEN_KODIERT,
    dekodiert: KENNZAHLEN_PASSWORT_SONDERZEICHEN,
    bleibtLesbar: "kennzahlen_leser",
  },
  {
    fall: "Passwort in einer nicht zerlegbaren Adresse",
    adresse: `postgres://kennzahlen_leser:${KENNZAHLEN_PASSWORT_UNZERLEGBAR_KODIERT}@[::1/hermes`,
    kodiert: KENNZAHLEN_PASSWORT_UNZERLEGBAR_KODIERT,
    dekodiert: KENNZAHLEN_PASSWORT_UNZERLEGBAR_DEKODIERT,
    bleibtLesbar: "connect ECONNREFUSED",
  },
];

for (const { fall, adresse, kodiert, dekodiert, bleibtLesbar } of FAELLE) {
  test(`${fall}: steht weder prozentkodiert noch dekodiert in einem Logtext`, async () => {
    config.store.kennzahlenDatabaseUrl = adresse;
    await kennzahlenTakt();
    assert.equal(maskiereLogText(`Passwort ${kodiert} ende`), "Passwort *** ende");
    assert.equal(maskiereLogText(`Passwort ${dekodiert} ende`), "Passwort *** ende");
    const fehler = maskiereLogText(`connect ECONNREFUSED ${adresse}`);
    assert.ok(fehler.includes(bleibtLesbar), fehler);
    assert.ok(!fehler.includes(kodiert), "die Adresse in der Fehlermeldung nennt das Passwort nicht");
  });
}

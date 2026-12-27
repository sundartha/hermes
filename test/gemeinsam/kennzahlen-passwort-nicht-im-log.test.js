import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { maskiereLogText } from "../../src/sperrdaten/eingang.ts";
import { kennzahlenTakt } from "../../src/store/eingang.js";
import { KENNZAHLEN_PASSWORT, KENNZAHLEN_PASSWORT_NICHT_DEKODIERBAR } from "./erfundene-geheimnisse.js";

const adresseMit = (zugang) => `postgres://${zugang}@127.0.0.1:1/hermes`;
const OHNE_PASSWORT = adresseMit("kennzahlen_leser");
const MIT_PASSWORT = adresseMit(`kennzahlen_leser:${KENNZAHLEN_PASSWORT}`);
const NICHT_DEKODIERBAR = adresseMit(`kennzahlen_leser:${KENNZAHLEN_PASSWORT_NICHT_DEKODIERBAR}`);

const FAELLE_BEVOR_EIN_PASSWORT_GEMERKT_IST = [
  { fall: "ohne Passwort bleibt der Text unverändert", adresse: OHNE_PASSWORT, text: "Anrufe heute 12 ende", imLog: "Anrufe heute 12 ende" },
  { fall: "ohne Passwort bleibt das Wort undefined stehen", adresse: OHNE_PASSWORT, text: "Wert undefined ende", imLog: "Wert undefined ende" },
];

const FAELLE_MIT_PASSWORT = [
  { fall: "das Passwort allein ist maskiert", adresse: MIT_PASSWORT, text: `Passwort ${KENNZAHLEN_PASSWORT} ende`, imLog: "Passwort *** ende" },
  {
    fall: "in der Adresse ist nur das Passwort maskiert",
    adresse: MIT_PASSWORT,
    text: `connect ECONNREFUSED ${MIT_PASSWORT}`,
    imLog: `connect ECONNREFUSED ${adresseMit("kennzahlen_leser:***")}`,
  },
  {
    fall: "ein Passwort mit ungültiger Prozentfolge ist maskiert",
    adresse: NICHT_DEKODIERBAR,
    text: `Passwort ${KENNZAHLEN_PASSWORT_NICHT_DEKODIERBAR} ende`,
    imLog: "Passwort *** ende",
  },
];

for (const { fall, adresse, text, imLog } of [...FAELLE_BEVOR_EIN_PASSWORT_GEMERKT_IST, ...FAELLE_MIT_PASSWORT]) {
  test(`Kennzahlen-Adresse im Log: ${fall}`, async () => {
    config.store.kennzahlenDatabaseUrl = adresse;
    await kennzahlenTakt();
    assert.equal(maskiereLogText(text), imLog);
  });
}

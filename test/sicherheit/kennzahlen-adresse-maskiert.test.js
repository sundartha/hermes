import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { config } from "../../src/config.ts";
import { maskiereLogText } from "../../src/sperrdaten/eingang.ts";
import { kennzahlenTakt } from "../../src/store/eingang.js";
import {
  KENNZAHLEN_PASSWORT_ABFRAGE,
  KENNZAHLEN_PASSWORT_ABFRAGE_KODIERT,
  KENNZAHLEN_PASSWORT_LEERER_HOST,
  KENNZAHLEN_PASSWORT_OHNE_SCHEMA,
  KENNZAHLEN_PASSWORT_UNZERLEGBAR,
} from "../gemeinsam/erfundene-geheimnisse.js";

const HOST = "kennzahlen-attrappe.invalid";
const UNZERLEGBARE_ADRESSE = `postgres://kennzahlen_leser:${KENNZAHLEN_PASSWORT_UNZERLEGBAR}@[::1/hermes`;

const FAELLE = [
  {
    fall: "Adresse ohne Schema mit Passwort in der Abfrage: nur das Passwort ist verdeckt",
    adresse: `${HOST}/hermes?password=${KENNZAHLEN_PASSWORT_OHNE_SCHEMA}`,
    logtexte: [
      [`Passwort ${KENNZAHLEN_PASSWORT_OHNE_SCHEMA} ende`, "Passwort *** ende"],
      ["Stryker was here! plan", "Stryker was here! plan"],
    ],
  },
  {
    fall: "Adresse, die vor dem Schema mit einem Schrägstrich beginnt: sie liefert kein Passwort, das Wort plan bleibt lesbar",
    adresse: `/x://kennzahlen_leser:plan@${HOST}/hermes`,
    logtexte: [["plan passt", "plan passt"]],
  },
  {
    fall: "Socket-Pfad als Adresse: der Lauf kommt bis zum Verbinden",
    adresse: "/tmp hermes",
    logtexte: [],
  },
  {
    fall: "Adresse mit leerem Host: der Lauf kommt bis zum Verbinden, das Passwort ist verdeckt",
    adresse: `postgres://kennzahlen_leser:${KENNZAHLEN_PASSWORT_LEERER_HOST}@/hermes?host=/tmp`,
    logtexte: [[`Passwort ${KENNZAHLEN_PASSWORT_LEERER_HOST} ende`, "Passwort *** ende"]],
  },
  {
    fall: "Passwort in der Abfrage: es ist kodiert und dekodiert verdeckt",
    adresse: `postgres://kennzahlen_leser@${HOST}/hermes?password=${KENNZAHLEN_PASSWORT_ABFRAGE_KODIERT}`,
    logtexte: [
      [`Passwort ${KENNZAHLEN_PASSWORT_ABFRAGE} ende`, "Passwort *** ende"],
      [`Roh ${KENNZAHLEN_PASSWORT_ABFRAGE_KODIERT} ende`, "Roh *** ende"],
    ],
  },
  {
    fall: "Passwort mit und-Zeichen: es ist ganz verdeckt, nicht nur sein erster Buchstabe",
    adresse: `postgres://kennzahlen_leser:a&b@${HOST}/hermes`,
    logtexte: [
      ["Passwort a&b ende", "Passwort *** ende"],
      ["alle Daten", "alle Daten"],
    ],
  },
  {
    fall: "Passwort mit at-Zeichen: es ist ganz verdeckt, nicht nur sein Anfang",
    adresse: `postgres://kennzahlen_leser:p@ss@${HOST}/hermes`,
    logtexte: [
      ["Passwort p@ss ende", "Passwort *** ende"],
      ["plan passt", "plan passt"],
    ],
  },
  {
    fall: "Passwort in der Abfrage ohne Benutzer: es ist verdeckt, der Port bleibt lesbar",
    adresse: `postgres://${HOST}:5432/hermes?password=a%40b`,
    logtexte: [
      ["Roh a%40b ende", "Roh *** ende"],
      ["Klar a@b ende", "Klar *** ende"],
      ["host 5432 ok", "host 5432 ok"],
    ],
  },
  {
    fall: "nicht zerlegbare Adresse: sie ist als Ganzes verdeckt",
    adresse: UNZERLEGBARE_ADRESSE,
    zerlegbar: false,
    logtexte: [[`Fehler bei ${UNZERLEGBARE_ADRESSE} ende`, "Fehler bei *** ende"]],
  },
];

for (const { fall, adresse, zerlegbar = true, logtexte } of FAELLE) {
  test(`Kennzahlen im Log, ${fall}`, async (t) => {
    const verbinden = t.mock.method(pg.Client.prototype, "connect", async () => {
      throw Object.assign(new Error("Testaufbau: keine Datenbank"), { code: "ECONNREFUSED" });
    });
    t.mock.method(console, "error", () => {});
    config.store.kennzahlenDatabaseUrl = adresse;

    await kennzahlenTakt();

    assert.equal(verbinden.mock.callCount(), zerlegbar ? 1 : 0, "nur eine zerlegbare Adresse führt bis zum Verbinden");
    for (const [text, erwartet] of logtexte) assert.equal(maskiereLogText(text), erwartet);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  RESTRICTED_PEM_BLOCK,
  RESTRICTED_TOKEN_IN_KARTE,
  RESTRICTED_TOKEN_MIT_ANHANG,
  RESTRICTED_TOKEN_MIT_KENNWORT,
  RESTRICTED_TOKEN_NACH_KENNUNG,
  RESTRICTED_TOKEN_ZWISCHEN,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { maskiereAbbrechbar } from "../gemeinsam/maskierung-im-worker.mjs";
import { findRestrictedData, firstRestrictedField, maskRestrictedText } from "../../src/sperrdaten/restricted-data.ts";

const KARTE = "4111 1111 1111 1111";
const TOKEN_ZWISCHEN = RESTRICTED_TOKEN_ZWISCHEN;
const KENNUNG_MIT_TOKEN = `123456 ${RESTRICTED_TOKEN_NACH_KENNUNG}`;
const PEM = RESTRICTED_PEM_BLOCK;
const TOKEN_IN_KARTE = RESTRICTED_TOKEN_IN_KARTE;
const TOKEN_MIT_KENNWORT = RESTRICTED_TOKEN_MIT_KENNWORT;
const TOKEN_MIT_ANHANG = RESTRICTED_TOKEN_MIT_ANHANG;
const KENNUNG_VOR_BLOCK = "123456";

const TREFFER_TABELLE = [
  [
    "Token liegt hinter einer Karte, ein zweiter Token liegt in der Kennung dahinter",
    `${KARTE} ${TOKEN_ZWISCHEN} ssn: ${KENNUNG_MIT_TOKEN}`,
    [
      ["payment_card", KARTE],
      ["credential_secret", TOKEN_ZWISCHEN],
      ["government_id", KENNUNG_MIT_TOKEN],
    ],
  ],
  [
    "Karte beginnt genau am Ende des Blocks und bleibt",
    `${PEM}${KARTE}`,
    [
      ["credential_secret", PEM],
      ["payment_card", KARTE],
    ],
  ],
  [
    "Token beginnt innerhalb einer Karte und wird verworfen",
    TOKEN_IN_KARTE,
    [["payment_card", "4111111111111111"]],
  ],
  [
    "zwei Kandidaten überlappen einander, nur der erste bleibt",
    `password=${TOKEN_MIT_KENNWORT}!`,
    [["credential_secret", TOKEN_MIT_KENNWORT]],
  ],
  [
    "Schlüsselblock beginnt genau am Ende einer Kennung und bleibt",
    `ssn: ${KENNUNG_VOR_BLOCK}${PEM}`,
    [
      ["government_id", KENNUNG_VOR_BLOCK],
      ["credential_secret", PEM],
    ],
  ],
  [
    "zwei Schlüsselblöcke grenzen aneinander und bleiben beide",
    `${PEM}${PEM}`,
    [
      ["credential_secret", PEM],
      ["credential_secret", PEM],
    ],
  ],
  ["Token am genauen Textende", TOKEN_ZWISCHEN, [["credential_secret", TOKEN_ZWISCHEN]]],
  [
    "Token reicht über die feste Musterlänge hinaus",
    TOKEN_MIT_ANHANG,
    [["credential_secret", TOKEN_MIT_ANHANG]],
  ],
];

for (const [name, text, erwartet] of TREFFER_TABELLE) {
  test(`restricted-data-grenzen: Treffer, ${name}`, () => {
    const treffer = findRestrictedData(text);
    assert.deepEqual(
      treffer.map((hit) => [hit.category, text.slice(hit.start, hit.end)]),
      erwartet,
    );
    assert.deepEqual(
      treffer.map((hit) => hit.end <= text.length),
      erwartet.map(() => true),
    );
  });
}

const KARTEN_TABELLE = [
  ["erste Ziffer 6 (obere Grenze)", "6011 1111 1111 1117", true],
  ["erste Ziffer 5", "5500 0000 0000 0004", true],
  ["erste Ziffer 7 (über der Grenze)", "7111 0000 0000 0001", false],
  ["letzte Gruppe mit 3 Ziffern", "4111 0000 0000 001", true],
  ["letzte Gruppe mit 5 Ziffern", "4111 0000 0000 00001", false],
  ["drei Gruppen 4-5-5, nur die erste passt", "4111 00000 00008", false],
  ["Luhn-gültige Ziffernfolge mit nicht passender Gruppenform", "4111 1111111 11111", false],
];

for (const [name, karte, erkannt] of KARTEN_TABELLE) {
  test(`restricted-data-grenzen: Kartenform, ${name}`, () => {
    const text = `Kartennummer: ${karte}`;
    assert.deepEqual(
      findRestrictedData(text).map((hit) => [hit.category, text.slice(hit.start, hit.end)]),
      erkannt ? [["payment_card", karte]] : [],
    );
  });
}

const MASKEN_TABELLE = [
  [
    "mehrere akzeptierte Spans",
    `${KARTE} ${TOKEN_ZWISCHEN} ssn: ${KENNUNG_MIT_TOKEN}`,
    "****1111 [restricted-credential] ssn: [restricted-government-id]",
  ],
  ["Karte direkt hinter dem Schlüsselblock", `${PEM}${KARTE}`, "[restricted-credential]****1111"],
  ["Schlüsselblock direkt hinter einer Kennung", `ssn: ${KENNUNG_VOR_BLOCK}${PEM}`, "ssn: [restricted-government-id][restricted-credential]"],
  ["zwei aneinandergrenzende Schlüsselblöcke", `${PEM}${PEM}`, "[restricted-credential][restricted-credential]"],
  ["Token in der Karte", `x ${TOKEN_IN_KARTE}`, "x sk-****1111abcd"],
  ["Kennwort mit Token", `password=${TOKEN_MIT_KENNWORT}!`, "password=[restricted-credential]!"],
  ["Token mit Anhang über die feste Musterlänge hinaus", TOKEN_MIT_ANHANG, "[restricted-credential]"],
  ["PIN nur mit Leerzeichen wird verdeckt", "PIN 1234", "PIN [restricted-credential]"],
  ["PIN mit „lautet“ wird verdeckt", "Meine PIN lautet 1234", "Meine PIN lautet [restricted-credential]"],
  ["„pin number“ wird verdeckt", "the pin number is 1234", "the pin number is [restricted-credential]"],
  ["Geheimzahl wird verdeckt", "Die Geheimzahl ist 1234", "Die Geheimzahl ist [restricted-credential]"],
  ["Passwort mit „lautet“ wird verdeckt", "das Passwort lautet Sommer2027", "das Passwort lautet [restricted-credential]"],
  ["„PIN Code“ mit Leerzeichen wird verdeckt", "PIN Code 1234", "PIN Code [restricted-credential]"],
  ["TAN mit mehr als vier Ziffern wird ganz verdeckt", "TAN 123456", "TAN [restricted-credential]"],
  ["Telefonnummer hinter dem Nachnamen Tan bleibt lesbar", "Ruf Herrn Tan 03012345678 an", "Ruf Herrn Tan 03012345678 an"],
  ["Telefonnummer mit zwei Leerzeichen hinter dem Nachnamen Tan bleibt lesbar", "Ruf Herrn Tan  03012345678 an", "Ruf Herrn Tan  03012345678 an"],
  ["Telefonnummer in Gruppen hinter dem Nachnamen Tan bleibt lesbar", "Frau Tan 6123 4567 bittet um Rückruf", "Frau Tan 6123 4567 bittet um Rückruf"],
  ["als „Tan“ geschriebene TAN mit Doppelpunkt wird verdeckt", "Tan: 123456", "Tan: [restricted-credential]"],
  ["als „Tan“ geschriebene TAN mit „ist“ wird verdeckt", "Die Tan ist 123456", "Die Tan ist [restricted-credential]"],
  ["Satz über ein fehlendes Passwort bleibt lesbar", "kein Passwort noetig", "kein Passwort noetig"],
  ["Bitte um einen Passwort-Link bleibt lesbar", "Passwort Reset-Link schicken", "Passwort Reset-Link schicken"],
  ["reines Buchstabenwort nach „lautet“ bleibt lesbar", "Das Passwort lautet geheim.", "Das Passwort lautet geheim."],
  ["drei Ziffern nach PIN bleiben lesbar", "PIN 123", "PIN 123"],
  ["PIN hinter zwei Beschriftungen wird verdeckt", "Geheimzahl: PIN: 1234", "Geheimzahl: PIN: [restricted-credential]"],
  ["PIN hinter „Passwort lautet“ wird verdeckt", "Das Passwort lautet PIN: 1234", "Das Passwort lautet PIN: [restricted-credential]"],
  ["Beschriftung im Kennwort wird mit verdeckt", "password: PIN:1234", "password: [restricted-credential]"],
  ["Schlüssel nach „lautet“ und Anführungszeichen wird ganz verdeckt", `Das Passwort lautet "${PEM}`, 'Das Passwort lautet "[restricted-credential]'],
  ["Schlüssel nach Doppelpunkt und Anführungszeichen wird ganz verdeckt", `Passwort: "${PEM}`, 'Passwort: "[restricted-credential]'],
  ["PIN in zwei Zifferngruppen wird ganz verdeckt, der Satz dahinter bleibt lesbar", "Die PIN 12 34 gilt ab morgen", "Die PIN [restricted-credential] gilt ab morgen"],
  ["PIN in zwei Zifferngruppen am Textende wird ganz verdeckt", "PIN 12 34", "PIN [restricted-credential]"],
  ["PIN in zwei Zifferngruppen nach Doppelpunkt wird ganz verdeckt", "PIN: 12 34", "PIN: [restricted-credential]"],
  ["PIN aus einzelnen Ziffern mit Leerzeichen wird ganz verdeckt", "PIN: 1 2 3 4.", "PIN: [restricted-credential]"],
  ["PIN mit Bindestrich hinter der Beschriftung wird verdeckt", "PIN-1234", "PIN-[restricted-credential]"],
  ["PIN mit Bindestrich zwischen den Ziffern wird ganz verdeckt, der Satz dahinter bleibt lesbar", "PIN ist 12-34, danke", "PIN ist [restricted-credential] danke"],
  ["TAN in zwei Vierergruppen wird ganz verdeckt, nicht nur die erste Gruppe", "TAN: 1234 5678", "TAN: [restricted-credential]"],
  ["Gültigkeitsdauer in Stunden hinter PIN bleibt lesbar", "PIN 24 Stunden gültig", "PIN 24 Stunden gültig"],
  ["Datum, ab dem eine PIN gilt, bleibt lesbar", "PIN gilt ab 01.02.2027", "PIN gilt ab 01.02.2027"],
  ["kurze Zifferngruppen hinter dem Nachnamen Tan bleiben lesbar", "Frau Tan 12 34", "Frau Tan 12 34"],
  ["PIN in zwei Zifferngruppen direkt vor einer Kartennummer wird verdeckt", "PIN: 12 34 378282246310005", "PIN: [restricted-credential] ****0005"],
  ["PIN am Stück direkt vor einer Kartennummer wird verdeckt", "PIN: 1234 378282246310005", "PIN: [restricted-credential] ****0005"],
  ["PIN vor einem Wort, an dem eine Kartennummer hängt, wird verdeckt", "PIN 5678 12ab-378282246310005", "PIN [restricted-credential] 12ab-****0005"],
  ["Datum direkt hinter der PIN bleibt lesbar", "PIN 1234 24.12.2026", "PIN [restricted-credential] 24.12.2026"],
  ["PIN mit angehängten Buchstaben wird ganz verdeckt", "PIN: 1234abc", "PIN: [restricted-credential]"],
];

for (const [name, text, erwartet] of MASKEN_TABELLE) {
  test(`restricted-data-grenzen: Maskierung, ${name}`, () => {
    assert.equal(maskRestrictedText(text), erwartet);
  });
}

test("restricted-data-grenzen: Maskierung, TAN direkt hinter einer leeren PIN-Angabe ist nicht mehr zu lesen", () => {
  assert.doesNotMatch(maskRestrictedText("pin number : TAN= 1234"), /1234/);
});

const SERVER_ANTWORTET_TABELLE = [
  ["eine Million Satzzeichen im Kennwort halten den Server nicht auf", `PIN: ${".".repeat(1_000_000)}x`, "PIN: [restricted-credential]"],
  ["250.000 PIN-Beschriftungen ohne Leerzeichen halten den Server nicht auf", `${"PIN:".repeat(250_000)}1234`, "PIN:[restricted-credential]"],
  ["PIN-Feld nur aus Punkten bleibt lesbar und hält den Server nicht auf", "PIN: .......... bitte erfragen", "PIN: .......... bitte erfragen"],
];

for (const [name, text, erwartet] of SERVER_ANTWORTET_TABELLE) {
  test(`restricted-data-grenzen: Maskierung, ${name}`, { timeout: 30_000 }, async (t) => {
    assert.equal(await maskiereAbbrechbar(t, text), erwartet);
  });
}

const ZUGANGSDATEN_IM_AUFTRAG = { category: "credential_secret", field: "objective" };

const FELD_TABELLE = [
  ["Roh-String als Wurzelwert", KARTE, { category: "payment_card", field: "(root)" }],
  ["Feld im Objekt", { notiz: KARTE }, { category: "payment_card", field: "notiz" }],
  ["Wert ohne Sperrdaten", "Guten Tag", null],
  ["Auftrag wird abgelehnt: PIN nur mit Leerzeichen", { objective: "PIN 1234" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN mit „lautet“", { objective: "Meine PIN lautet 1234" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: „pin number“", { objective: "the pin number is 1234" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: Geheimzahl", { objective: "Die Geheimzahl ist 1234" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: Passwort mit „lautet“", { objective: "das Passwort lautet Sommer2027" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN in zwei Zifferngruppen", { objective: "PIN 12 34" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN in zwei Zifferngruppen nach Doppelpunkt", { objective: "PIN: 12 34" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN aus einzelnen Ziffern mit Leerzeichen", { objective: "PIN: 1 2 3 4." }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN mit Bindestrich zwischen den Ziffern", { objective: "PIN ist 12-34, danke" }, ZUGANGSDATEN_IM_AUFTRAG],
  ["Auftrag wird abgelehnt: PIN mit Bindestrich hinter der Beschriftung", { objective: "PIN-1234" }, ZUGANGSDATEN_IM_AUFTRAG],
];

for (const [name, wert, erwartet] of FELD_TABELLE) {
  test(`restricted-data-grenzen: Feld, ${name}`, () => {
    assert.deepEqual(firstRestrictedField(wert, []), erwartet);
  });
}

import assert from "node:assert/strict";
import test from "node:test";

import { pruefeBestellung } from "../../scripts/ersatz/bestellungen.mjs";

const kenntNurSuche = (methode, pfad) => methode === "POST" && pfad === "/search";
const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });

for (const [fall, angaben, erwartet] of [
  ["ohne Inhalt und Anzahl ist der Inhalt leer und gilt fuer eine Anfrage", { status: 503 }, { status: 503, inhalt: "", anzahl: 1 }],
  ["der kleinste erlaubte Status ist 200", { status: 200, inhalt: "{}", anzahl: 2 }, { status: 200, inhalt: "{}", anzahl: 2 }],
  ["der groesste erlaubte Status ist 599", { status: 599, inhalt: "kein json", anzahl: 1 }, { status: 599, inhalt: "kein json", anzahl: 1 }],
  ["sie kann fuer alle weiteren Anfragen gelten", { status: 429, inhalt: "null", anzahl: "alle" }, { status: 429, inhalt: "null", anzahl: "alle" }],
  ["die Antwort kann fuer eine Anfrage ausbleiben", { ausbleibt: true }, { ausbleibt: true, anzahl: 1 }],
  ["die Antwort kann fuer alle weiteren Anfragen ausbleiben", { ausbleibt: true, anzahl: "alle" }, { ausbleibt: true, anzahl: "alle" }],
]) {
  test(`Bestellung beim Ersatz-Server angenommen: ${fall}`, () => {
    assert.deepEqual(pruefeBestellung({ ...SUCHE, ...angaben }, kenntNurSuche), { bestellung: { ...SUCHE, ...erwartet } });
  });
}

for (const [fall, koerper, genannt] of [
  ["Status 99", { ...SUCHE, status: 99 }, /status/],
  ["Status 199", { ...SUCHE, status: 199 }, /status/],
  ["Status 600", { ...SUCHE, status: 600 }, /status/],
  ["Status 200.5", { ...SUCHE, status: 200.5 }, /status/],
  ["Status als Text", { ...SUCHE, status: "503" }, /status/],
  ["kein Status", { ...SUCHE }, /status/],
  ["Anzahl 0", { ...SUCHE, status: 503, anzahl: 0 }, /anzahl/],
  ["Anzahl 1.5", { ...SUCHE, status: 503, anzahl: 1.5 }, /anzahl/],
  ["Anzahl als anderes Wort als alle", { ...SUCHE, status: 503, anzahl: "viele" }, /anzahl/],
  ["Inhalt als Objekt statt Text", { ...SUCHE, status: 503, inhalt: {} }, /inhalt/],
  ["ausbleibende Antwort mit Status", { ...SUCHE, ausbleibt: true, status: 503 }, /ausbleibt gilt nur ohne status und inhalt/],
  ["ausbleibende Antwort mit Inhalt", { ...SUCHE, ausbleibt: true, inhalt: "{}" }, /ausbleibt gilt nur ohne status und inhalt/],
  ["ausbleibt false statt true", { ...SUCHE, ausbleibt: false }, /ausbleibt muss true sein/],
  ["ausbleibende Antwort mit Anzahl 0", { ...SUCHE, ausbleibt: true, anzahl: 0 }, /anzahl muss/],
  ["vertippter Name einer Angabe", { ...SUCHE, status: 503, anzhal: "alle" }, /anzhal/],
  ["ein Weg, den der Ersatz-Server nicht kennt", { methode: "GET", pfad: "/v2/gibt-es-nicht", status: 503 }, /GET \/v2\/gibt-es-nicht/],
]) {
  test(`Bestellung beim Ersatz-Server abgelehnt, die Meldung nennt den Grund: ${fall}`, () => {
    const { fehler, bestellung } = pruefeBestellung(koerper, kenntNurSuche);
    assert.match(fehler, genannt);
    assert.equal(bestellung, undefined, "eine abgelehnte Bestellung liefert nichts, das gelten koennte");
  });
}

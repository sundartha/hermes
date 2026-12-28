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
  ["der Auftrag kann trotz bestelltem Fehler ausgefuehrt werden", { status: 500, wirkt: "sofort" }, { status: 500, inhalt: "", wirkt: "sofort", anzahl: 1 }],
  ["der Auftrag kann sofort ausgefuehrt werden, obwohl die Antwort ausbleibt", { ausbleibt: true, wirkt: "sofort" }, { ausbleibt: true, wirkt: "sofort", anzahl: 1 }],
  ["der Auftrag kann erst beim Zuruecknehmen der ausbleibenden Antwort ausgefuehrt werden", { ausbleibt: true, wirkt: "beim_zuruecknehmen" }, { ausbleibt: true, wirkt: "beim_zuruecknehmen", anzahl: 1 }],
  ["ein Fehler kann nur fuer Anfragen mit einem bestimmten Formularfeld gelten", { status: 500, feld: "metadata[kasse]" }, { status: 500, inhalt: "", feld: "metadata[kasse]", anzahl: 1 }],
  ["eine Antwort kann nur fuer Anfragen mit einem bestimmten Formularfeld ausbleiben", { ausbleibt: true, feld: "metadata[kasse]" }, { ausbleibt: true, feld: "metadata[kasse]", anzahl: 1 }],
  ["ein Fehler kann nur fuer Anfragen mit einem bestimmten Text gelten", { status: 500, enthaelt: "erika@kunde.example" }, { status: 500, inhalt: "", enthaelt: "erika@kunde.example", anzahl: 1 }],
  ["eine Antwort kann nur fuer Anfragen mit einem bestimmten Text ausbleiben", { ausbleibt: true, enthaelt: "erika@kunde.example" }, { ausbleibt: true, enthaelt: "erika@kunde.example", anzahl: 1 }],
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
  ["ausbleibende Antwort mit unbekanntem Wert fuer wirkt", { ...SUCHE, ausbleibt: true, wirkt: "spaeter" }, /wirkt muss .*sofort.*beim_zuruecknehmen/],
  ["Status mit unbekanntem Wert fuer wirkt", { ...SUCHE, status: 500, wirkt: true }, /wirkt muss .*sofort/],
  ["wirkt beim_zuruecknehmen ohne ausbleibt", { ...SUCHE, status: 500, wirkt: "beim_zuruecknehmen" }, /beim_zuruecknehmen.*ausbleibt/],
  ["leeres Feld", { ...SUCHE, status: 500, feld: "" }, /feld muss/],
  ["Feld als Zahl", { ...SUCHE, ausbleibt: true, feld: 5 }, /feld muss/],
  ["leerer Text", { ...SUCHE, status: 500, enthaelt: "" }, /enthaelt muss/],
  ["Text als Zahl", { ...SUCHE, ausbleibt: true, enthaelt: 5 }, /enthaelt muss/],
  ["vertippter Name einer Angabe", { ...SUCHE, status: 503, anzhal: "alle" }, /anzhal/],
  ["ein Weg, den der Ersatz-Server nicht kennt", { methode: "GET", pfad: "/v2/gibt-es-nicht", status: 503 }, /GET \/v2\/gibt-es-nicht/],
]) {
  test(`Bestellung beim Ersatz-Server abgelehnt, die Meldung nennt den Grund: ${fall}`, () => {
    const { fehler, bestellung } = pruefeBestellung(koerper, kenntNurSuche);
    assert.match(fehler, genannt);
    assert.equal(bestellung, undefined, "eine abgelehnte Bestellung liefert nichts, das gelten koennte");
  });
}

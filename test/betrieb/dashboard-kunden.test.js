import assert from "node:assert/strict";
import { test } from "node:test";

import dashboard from "../../docs/betrieb/grafana/dashboard.json" with { type: "json" };
import { DIENSTE } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";
import { sendetVon } from "./hermes-reihen.js";

const woche = (zeitraum, mitErgebnis, zahlende) => {
  const merkmale = { kennzahl: "kunden_mit_ergebnis", zeitraum, merkmal: "gesamt", auspraegung: "gesamt" };
  return (server) => [...server.stand("hermes_customers_part", merkmale, mitErgebnis), ...server.stand("hermes_customers_base", merkmale, zahlende)];
};
const DREI_WOCHEN = [woche("2027-01-11", 0, 5), woche("2027-01-25", 6, 8), woche("2027-01-18", 2, 4)];
const serverMeldet = (instanz) => DREI_WOCHEN.flatMap((reihenVon) => reihenVon(sendetVon(DIENSTE.produktion, instanz)));

test("Im Abschnitt „Kunden“ steht „Kunden mit Ergebnis“ als erstes Panel", () => {
  const vonObenNachUnten = dashboard.panels.toSorted((eins, zwei) => eins.gridPos.y - zwei.gridPos.y || eins.gridPos.x - zwei.gridPos.x).map(({ title }) => title);
  const beginn = vonObenNachUnten.indexOf("Kunden");
  assert.notEqual(beginn, -1, "Das Dashboard hat keinen Abschnitt „Kunden“");
  assert.equal(vonObenNachUnten[beginn + 1], "Kunden mit Ergebnis");
});

test("„Kunden mit Ergebnis“ zeigt je Woche Anteil und beide Anzahlen, die neueste Woche oben, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige("Kunden mit Ergebnis", { umgebung: "Produktion", reihen: [...serverMeldet("a"), ...serverMeldet("b")] }), [
    { "Woche ab": "2027-01-25", Anteil: "75 %", "Kunden mit Ergebnis": 6, "Zahlende Kunden": 8 },
    { "Woche ab": "2027-01-18", Anteil: "50 %", "Kunden mit Ergebnis": 2, "Zahlende Kunden": 4 },
    { "Woche ab": "2027-01-11", Anteil: "0 %", "Kunden mit Ergebnis": 0, "Zahlende Kunden": 5 },
  ]);
});

test("Hat noch keine Woche einen Wert, bleibt „Kunden mit Ergebnis“ leer statt 0 % zu zeigen", async () => {
  assert.deepEqual(await zeige("Kunden mit Ergebnis", { umgebung: "Produktion", reihen: [] }), []);
});

const HAEUFIGKEIT = "Anrufe mit Ergebnis je aktivem Kunden";
const HAEUFIGKEIT_NACH_RICHTUNG = "Anrufe mit Ergebnis je aktivem Kunden, nach Richtung";

const haeufigkeitMeldet = (instanz) => {
  const server = sendetVon(DIENSTE.produktion, instanz);
  const summe = (zeitraum, [merkmal, auspraegung], [zaehler, nenner]) => {
    const merkmale = { kennzahl: "haeufigkeit", zeitraum, merkmal, auspraegung };
    return [...server.stand("hermes_customers_part", merkmale, zaehler), ...server.stand("hermes_customers_base", merkmale, nenner)];
  };
  return [
    ...serverMeldet(instanz),
    ...summe("2027-01-18", ["gesamt", "gesamt"], [5, 2]),
    ...summe("2027-01-25", ["gesamt", "gesamt"], [36, 12]),
    ...summe("2027-01-25", ["richtung", "outbound"], [24, 12]),
    ...summe("2027-01-25", ["richtung", "inbound"], [12, 12]),
  ];
};
const ZWEI_SERVER = { umgebung: "Produktion", reihen: [...haeufigkeitMeldet("a"), ...haeufigkeitMeldet("b")] };

test("„Anrufe mit Ergebnis je aktivem Kunden“ zeigt je Woche 2,5 bei fünf Anrufen und zwei Kunden, daneben beide Anzahlen, die neueste Woche oben, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige(HAEUFIGKEIT, ZWEI_SERVER), [
    { "Woche ab": "2027-01-25", "Je aktivem Kunden": 3, "Anrufe mit Ergebnis": 36, "Aktive Kunden": 12 },
    { "Woche ab": "2027-01-18", "Je aktivem Kunden": 2.5, "Anrufe mit Ergebnis": 5, "Aktive Kunden": 2 },
  ]);
});

test("Nach Richtung zeigt das Dashboard für die letzte Woche ausgehende und eingehende Anrufe mit Ergebnis je aktivem Kunden", async () => {
  const zeilen = await zeige(HAEUFIGKEIT_NACH_RICHTUNG, ZWEI_SERVER);

  assert.deepEqual(zeilen.toSorted((eins, zwei) => eins.Richtung.localeCompare(zwei.Richtung)), [
    { "Woche ab": "2027-01-25", Richtung: "Ausgehend", "Je aktivem Kunden": 2, "Anrufe mit Ergebnis": 24, "Aktive Kunden": 12 },
    { "Woche ab": "2027-01-25", Richtung: "Eingehend", "Je aktivem Kunden": 1, "Anrufe mit Ergebnis": 12, "Aktive Kunden": 12 },
  ]);
});

for (const titel of [HAEUFIGKEIT, HAEUFIGKEIT_NACH_RICHTUNG]) {
  test(`Hat noch keine Woche einen Wert, bleibt „${titel}“ leer`, async () => {
    assert.deepEqual(await zeige(titel, { umgebung: "Produktion", reihen: [] }), []);
  });
}

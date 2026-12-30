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

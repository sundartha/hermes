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

const summenVon = (instanz, kennzahl) => {
  const server = sendetVon(DIENSTE.produktion, instanz);
  return (zeitraum, [merkmal, auspraegung], [zaehler, nenner]) => {
    const merkmale = { kennzahl, zeitraum, merkmal, auspraegung };
    return [...server.stand("hermes_customers_part", merkmale, zaehler), ...server.stand("hermes_customers_base", merkmale, nenner)];
  };
};

const haeufigkeitMeldet = (instanz) => {
  const summe = summenVon(instanz, "haeufigkeit");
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

const GELINGEN = "Ausgehende Aufträge mit Ergebnis";
const GRUENDE = "Warum Aufträge kein Ergebnis hatten";

const GRUND_IM_DASHBOARD = [
  { grund: "no-answer", text: "Keine Antwort", auftraege: 30, anteil: "15 %" },
  { grund: "mailbox", text: "Mailbox", auftraege: 20, anteil: "10 %" },
  { grund: "provider-error", text: "Fehler beim Sprachdienst", auftraege: 16, anteil: "8 %" },
  { grund: "content-guardrail", text: "Von der Inhaltsprüfung beendet", auftraege: 15, anteil: "7.5 %" },
  { grund: "busy", text: "Besetzt", auftraege: 14, anteil: "7 %" },
  { grund: "canceled", text: "Abgebrochen", auftraege: 13, anteil: "6.5 %" },
  { grund: "failed", text: "Fehlgeschlagen", auftraege: 12, anteil: "6 %" },
  { grund: "not-placed", text: "Nicht gestartet", auftraege: 11, anteil: "5.5 %" },
  { grund: "unreachable", text: "Nicht erreichbar", auftraege: 10, anteil: "5 %" },
  { grund: "result-unknown", text: "Ausgang unbekannt", auftraege: 9, anteil: "4.5 %" },
  { grund: "at-capacity", text: "Hermes ausgelastet", auftraege: 8, anteil: "4 %" },
  { grund: "niemand", text: "Abgehoben, niemand sprach", auftraege: 7, anteil: "3.5 %" },
  { grund: "ohne_zusammenfassung", text: "Ohne Zusammenfassung", auftraege: 6, anteil: "3 %" },
  { grund: "unklar", text: "Unklar, wer dran war", auftraege: 5, anteil: "2.5 %" },
  { grund: "sonstige", text: "Nicht abgehoben, Grund unbekannt", auftraege: 4, anteil: "2 %" },
  { grund: "andere", text: "Andere", auftraege: 3, anteil: "1.5 %" },
  { grund: "max-duration-cap", text: "Höchstdauer erreicht", auftraege: 2, anteil: "1 %" },
  { grund: "budget-exhausted", text: "Minuten aufgebraucht", auftraege: 1, anteil: "0.5 %" },
];

const gelingenMeldet = (instanz) => {
  const summe = summenVon(instanz, "gelingen");
  return [
    ...haeufigkeitMeldet(instanz),
    ...summe("2027-01-18", ["gesamt", "gesamt"], [6, 10]),
    ...summe("2027-01-25", ["gesamt", "gesamt"], [14, 200]),
    ...GRUND_IM_DASHBOARD.toReversed().flatMap(({ grund, auftraege }) => summe("2027-01-25", ["grund", grund], [auftraege, 200])),
  ];
};
const GELINGEN_VON_ZWEI_SERVERN = { umgebung: "Produktion", reihen: [...gelingenMeldet("a"), ...gelingenMeldet("b")] };

test("„Ausgehende Aufträge mit Ergebnis“ zeigt je Woche 60 % bei sechs von zehn Aufträgen, daneben beide Anzahlen, die neueste Woche oben, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige(GELINGEN, GELINGEN_VON_ZWEI_SERVERN), [
    { "Woche ab": "2027-01-25", Anteil: "7 %", "Aufträge mit Ergebnis": 14, "Alle Aufträge": 200 },
    { "Woche ab": "2027-01-18", Anteil: "60 %", "Aufträge mit Ergebnis": 6, "Alle Aufträge": 10 },
  ]);
});

test("„Warum Aufträge kein Ergebnis hatten“ zeigt für die letzte Woche jeden Grund in Worten mit Anteil und beiden Anzahlen, den häufigsten oben", async () => {
  assert.deepEqual(
    await zeige(GRUENDE, GELINGEN_VON_ZWEI_SERVERN),
    GRUND_IM_DASHBOARD.map(({ text, auftraege, anteil }) => ({ "Woche ab": "2027-01-25", Grund: text, Anteil: anteil, "Aufträge mit diesem Grund": auftraege, "Alle Aufträge": 200 })),
  );
});

const NACHFASSEN = "Erneut angerufen binnen 24 Stunden";

const nachfassenMeldet = (instanz) => {
  const summe = summenVon(instanz, "nachfassen");
  return [...gelingenMeldet(instanz), ...summe("2027-01-18", ["gesamt", "gesamt"], [1, 4]), ...summe("2027-01-25", ["gesamt", "gesamt"], [6, 60])];
};

test("„Erneut angerufen binnen 24 Stunden“ zeigt je Woche 25 % bei einem von vier Anrufen, daneben beide Anzahlen, die neueste Woche oben, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige(NACHFASSEN, { umgebung: "Produktion", reihen: [...nachfassenMeldet("a"), ...nachfassenMeldet("b")] }), [
    { "Woche ab": "2027-01-25", Anteil: "10 %", "Erneut angerufen": 6, "Ausgehende Anrufe mit Ergebnis": 60 },
    { "Woche ab": "2027-01-18", Anteil: "25 %", "Erneut angerufen": 1, "Ausgehende Anrufe mit Ergebnis": 4 },
  ]);
});

const AUFTEILUNG = "Anteil der Anrufe mit Ergebnis nach Merkmal";

const AUFTEILUNG_IM_DASHBOARD = [
  { merkmal: "richtung", auspraegung: "outbound", zeile: ["Richtung", "Ausgehend"], mitErgebnis: 30, alle: 40, anteil: "75 %" },
  { merkmal: "richtung", auspraegung: "inbound", zeile: ["Richtung", "Eingehend"], mitErgebnis: 10, alle: 20, anteil: "50 %" },
  { merkmal: "rueckfragen", auspraegung: "0", zeile: ["Rückfragen", "0"], mitErgebnis: 27, alle: 45, anteil: "60 %" },
  { merkmal: "rueckfragen", auspraegung: "1", zeile: ["Rückfragen", "1"], mitErgebnis: 13, alle: 15, anteil: "86.667 %" },
  { merkmal: "sprache", auspraegung: "de", zeile: ["Sprache", "de"], mitErgebnis: 40, alle: 60, anteil: "66.667 %" },
  { merkmal: "stunde", auspraegung: "09", zeile: ["Stunde beim Kunden", "09"], mitErgebnis: 28, alle: 35, anteil: "80 %" },
  { merkmal: "stunde", auspraegung: "14", zeile: ["Stunde beim Kunden", "14"], mitErgebnis: 12, alle: 25, anteil: "48 %" },
  { merkmal: "tarif", auspraegung: "starter", zeile: ["Tarif", "starter"], mitErgebnis: 36, alle: 48, anteil: "75 %" },
  { merkmal: "tarif", auspraegung: "unbekannt", zeile: ["Tarif", "Unbekannt"], mitErgebnis: 4, alle: 12, anteil: "33.333 %" },
  { merkmal: "zielland", auspraegung: "IT", zeile: ["Zielland", "IT"], mitErgebnis: 18, alle: 24, anteil: "75 %" },
  { merkmal: "zielland", auspraegung: "andere", zeile: ["Zielland", "Andere"], mitErgebnis: 12, alle: 16, anteil: "75 %" },
];

const aufteilungMeldet = (instanz) => {
  const summe = summenVon(instanz, "anrufe");
  return [
    ...nachfassenMeldet(instanz),
    ...summe("2027-01-18", ["gesamt", "gesamt"], [5, 10]),
    ...summe("2027-01-25", ["gesamt", "gesamt"], [40, 60]),
    ...AUFTEILUNG_IM_DASHBOARD.toReversed().flatMap(({ merkmal, auspraegung, mitErgebnis, alle }) => summe("2027-01-25", [merkmal, auspraegung], [mitErgebnis, alle])),
  ];
};

test("„Anteil der Anrufe mit Ergebnis nach Merkmal“ zeigt für die letzte Woche je Merkmal alle Ausprägungen beieinander, mit Anteil und beiden Anzahlen, und zählt bei zwei Servern nichts doppelt", async () => {
  const zeilen = await zeige(AUFTEILUNG, { umgebung: "Produktion", reihen: [...aufteilungMeldet("a"), ...aufteilungMeldet("b")] });

  assert.deepEqual(
    zeilen.map((zeile) => zeile.Merkmal),
    ["Richtung", "Richtung", "Rückfragen", "Rückfragen", "Sprache", "Stunde beim Kunden", "Stunde beim Kunden", "Tarif", "Tarif", "Zielland", "Zielland"],
  );
  assert.deepEqual(
    zeilen.filter(({ Merkmal }) => Merkmal === "Stunde beim Kunden").map((zeile) => zeile["Ausprägung"]),
    ["09", "14"],
  );
  assert.deepEqual(
    new Set(zeilen),
    new Set(AUFTEILUNG_IM_DASHBOARD.map(({ zeile: [merkmal, auspraegung], mitErgebnis, alle, anteil }) => ({
      "Woche ab": "2027-01-25", Merkmal: merkmal, "Ausprägung": auspraegung, Anteil: anteil, "Anrufe mit Ergebnis": mitErgebnis, "Alle Anrufe": alle,
    }))),
  );
});

const START = "Neue Kunden mit Ergebnis in 7 Tagen";
const STUFEN = "Wie weit neue Kunden in 7 Tagen kommen";

const STUFE_IM_DASHBOARD = [
  { stufe: "ergebnis", text: "Anruf mit Ergebnis", kunden: 28, anteil: "35 %" },
  { stufe: "bezahlt", text: "Bezahlt, noch keine Nummer", kunden: 16, anteil: "20 %" },
  { stufe: "erster_auftrag", text: "Erster Auftrag, noch kein Ergebnis", kunden: 14, anteil: "17.5 %" },
  { stufe: "nummer_aktiv", text: "Nummer aktiv, noch kein Auftrag", kunden: 12, anteil: "15 %" },
  { stufe: "andere", text: "Andere", kunden: 10, anteil: "12.5 %" },
];

const startMeldet = (instanz) => {
  const summe = summenVon(instanz, "start");
  return [
    ...aufteilungMeldet(instanz),
    ...summe("2027-01-18", ["gesamt", "gesamt"], [10, 12]),
    ...summe("2027-01-25", ["gesamt", "gesamt"], [28, 80]),
    ...STUFE_IM_DASHBOARD.toReversed().flatMap(({ stufe, kunden }) => summe("2027-01-25", ["stufe", stufe], [kunden, 80])),
  ];
};
const START_VON_ZWEI_SERVERN = { umgebung: "Produktion", reihen: [...startMeldet("a"), ...startMeldet("b")] };

test("„Neue Kunden mit Ergebnis in 7 Tagen“ zeigt je Woche den Anteil und beide Anzahlen, die neueste Woche oben, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige(START, START_VON_ZWEI_SERVERN), [
    { "Woche ab": "2027-01-25", Anteil: "35 %", "Mit Ergebnis in 7 Tagen": 28, "Neue Kunden": 80 },
    { "Woche ab": "2027-01-18", Anteil: "83.333 %", "Mit Ergebnis in 7 Tagen": 10, "Neue Kunden": 12 },
  ]);
});

test("„Wie weit neue Kunden in 7 Tagen kommen“ zeigt für die letzte Woche jede Stufe in Worten mit Anteil und beiden Anzahlen, die häufigste oben", async () => {
  assert.deepEqual(
    await zeige(STUFEN, START_VON_ZWEI_SERVERN),
    STUFE_IM_DASHBOARD.map(({ text, kunden, anteil }) => ({ "Woche ab": "2027-01-25", Stufe: text, Anteil: anteil, "Kunden auf dieser Stufe": kunden, "Neue Kunden": 80 })),
  );
});

const BLEIBEN = "Neue Kunden, die in den Monaten danach noch telefonieren";

const bleibenMeldet = (instanz) => {
  const summe = summenVon(instanz, "bleiben");
  return [
    ...startMeldet(instanz),
    ...summe("2027-03-01", ["startmonat", "2027-01"], [9, 12]),
    ...summe("2027-03-01", ["startmonat", "2027-02"], [16, 20]),
    ...summe("2027-02-01", ["startmonat", "2027-01"], [6, 12]),
  ];
};

test("„Neue Kunden, die in den Monaten danach noch telefonieren“ zeigt den neuesten Startmonat oben, darunter je Monat danach den Anteil und beide Anzahlen, und zählt bei zwei Servern nichts doppelt", async () => {
  assert.deepEqual(await zeige(BLEIBEN, { umgebung: "Produktion", reihen: [...bleibenMeldet("a"), ...bleibenMeldet("b")] }), [
    { Startmonat: "2027-02", "Monat ab": "2027-03-01", Anteil: "80 %", "Telefonieren noch": 16, "Kunden des Startmonats": 20 },
    { Startmonat: "2027-01", "Monat ab": "2027-02-01", Anteil: "50 %", "Telefonieren noch": 6, "Kunden des Startmonats": 12 },
    { Startmonat: "2027-01", "Monat ab": "2027-03-01", Anteil: "75 %", "Telefonieren noch": 9, "Kunden des Startmonats": 12 },
  ]);
});

for (const titel of [HAEUFIGKEIT, HAEUFIGKEIT_NACH_RICHTUNG, GELINGEN, GRUENDE, NACHFASSEN, AUFTEILUNG, START, STUFEN, BLEIBEN]) {
  test(`Hat noch kein Zeitraum einen Wert, bleibt „${titel}“ leer`, async () => {
    assert.deepEqual(await zeige(titel, { umgebung: "Produktion", reihen: [] }), []);
  });
}

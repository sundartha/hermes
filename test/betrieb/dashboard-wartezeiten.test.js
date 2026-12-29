import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE, JETZT_MS, routenReihen, wartezeitReihen } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";

const MINUTE_MS = 60_000;
const vor = (stunden, minuten = 0) => JETZT_MS - (stunden * 60 + minuten) * MINUTE_MS;
const BEZAHLSEITE = "POST /api/self-service/billing/checkout-session";

const strecke = (name, aufrufe, verlauf = {}) => wartezeitReihen({ dienst: DIENSTE.produktion, lebtBisMs: JETZT_MS, strecke: name, aufrufe, ...verlauf });
const adresse = (aufruf, aufrufe, verlauf = {}) => routenReihen({ dienst: DIENSTE.produktion, lebtBisMs: JETZT_MS, aufruf, aufrufe, ...verlauf });
const rangliste = (reihen, zeitraum = "24h") => zeige("Hier wartet der Kunde", { umgebung: "Produktion", zeitraum, reihen });

test("„Hier wartet der Kunde“ zeigt je Strecke Durchschnitt, langsamste 5 %, Anzahl und Summe, die langsamste Strecke oben", async () => {
  const zeilen = await rangliste([
    ...strecke("auftrag_bis_gewaehlt", [{ umMs: vor(3), s: 3, anzahl: 2 }]),
    ...adresse(BEZAHLSEITE, [{ umMs: vor(5), ms: 400, anzahl: 1 }, { umMs: vor(2), ms: 800, anzahl: 3 }]),
    ...strecke("auflegen_bis_ergebnis", [{ umMs: vor(6), s: 10, anzahl: 1 }, { umMs: vor(4), s: 13, anzahl: 1 }, { umMs: vor(1), s: 16, anzahl: 1 }]),
  ]);
  assert.deepEqual(zeilen, [
    { Strecke: "Auflegen bis Ergebnis", Durchschnitt: "13 s", "Langsamste 5 % ab": "27.75 s", Anzahl: 3, Summe: "39 s" },
    { Strecke: "Auftrag bis gewählt", Durchschnitt: "3 s", "Langsamste 5 % ab": "3.9 s", Anzahl: 2, Summe: "6 s" },
    { Strecke: "Bezahlseite öffnen", Durchschnitt: "0.7 s", "Langsamste 5 % ab": "0.967 s", Anzahl: 4, Summe: "2.8 s" },
  ]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Strecke", "Durchschnitt", "Langsamste 5 % ab", "Anzahl", "Summe"], "Spalten von links nach rechts");
});

test("Auch „Abheben bis erstes Wort“ steht mit lesbarem Namen in der Rangliste", async () => {
  assert.deepEqual(await rangliste(strecke("abheben_bis_erstes_wort", [{ umMs: vor(2), s: 1.5, anzahl: 1 }])), [
    { Strecke: "Abheben bis erstes Wort", Durchschnitt: "1.5 s", "Langsamste 5 % ab": "1.95 s", Anzahl: 1, Summe: "1.5 s" },
  ]);
});

const beide = (aufrufe, verlauf) => [
  ...strecke("auftrag_bis_gewaehlt", aufrufe.map(({ umMs, anzahl, alt }) => ({ umMs, anzahl, s: alt ? 50 : 3 })), verlauf),
  ...adresse(BEZAHLSEITE, aufrufe.map(({ umMs, anzahl, alt }) => ({ umMs, anzahl, ms: alt ? 5000 : 800 })), verlauf),
];
const HUNDERT_AELTERE = { umMs: vor(30), anzahl: 100, alt: true };
const drei = (umMs) => ({ umMs, anzahl: 3 });

const SECHS_VORGAENGE = [
  { lage: "ohne Neustart", reihen: beide([HUNDERT_AELTERE, drei(vor(10)), drei(vor(2))]) },
  { lage: "bei einem Neustart oder Ausrollen mitten im Zeitraum", reihen: [...beide([HUNDERT_AELTERE], { lebtBisMs: vor(12) }), ...beide([drei(vor(12)), drei(vor(2))], { instanz: "b" })] },
  { lage: "bei einem Neustart 2 Minuten vor Beginn des Zeitraums", reihen: [...beide([HUNDERT_AELTERE], { lebtBisMs: vor(24, 2) }), ...beide([drei(vor(10)), drei(vor(2))], { instanz: "b" })] },
  { lage: "bei 10 Minuten Sendepause mitten im Zeitraum", reihen: beide([HUNDERT_AELTERE, drei(vor(11, 55)), drei(vor(2))], { sendepause: { vonMs: vor(12), bisMs: vor(11, 50) } }) },
  { lage: "bei 10 Minuten Sendepause über den Beginn des Zeitraums", reihen: beide([HUNDERT_AELTERE, drei(vor(10)), drei(vor(2))], { sendepause: { vonMs: vor(24, 5), bisMs: vor(23, 55) } }) },
  { lage: "bei 70 Minuten Sendepause mitten im Zeitraum", reihen: beide([HUNDERT_AELTERE, drei(vor(11, 55)), drei(vor(2))], { sendepause: { vonMs: vor(12), bisMs: vor(10, 50) } }) },
  { lage: "bei 70 Minuten Sendepause über den Beginn des Zeitraums", reihen: beide([HUNDERT_AELTERE, drei(vor(10)), drei(vor(2))], { sendepause: { vonMs: vor(25, 5), bisMs: vor(23, 55) } }) },
];

for (const { lage, reihen } of SECHS_VORGAENGE) {
  test(`Von 100 älteren und 6 Vorgängen im Zeitraum zählt die Rangliste genau die 6: ${lage}`, async () => {
    assert.deepEqual(await rangliste(reihen), [
      { Strecke: "Auftrag bis gewählt", Durchschnitt: "3 s", "Langsamste 5 % ab": "3.9 s", Anzahl: 6, Summe: "18 s" },
      { Strecke: "Bezahlseite öffnen", Durchschnitt: "0.8 s", "Langsamste 5 % ab": "0.975 s", Anzahl: 6, Summe: "4.8 s" },
    ]);
  });
}

for (const { lage, davor, danach, zeile } of [
  { lage: "einer mit 3 s, danach einer mit 13 s", davor: { s: 3, anzahl: 1 }, danach: { s: 13, anzahl: 1 }, zeile: { Durchschnitt: "8 s", "Langsamste 5 % ab": "14.3 s", Anzahl: 2, Summe: "16 s" } },
  { lage: "fünf mit 3 s, danach einer mit 50 s", davor: { s: 3, anzahl: 5 }, danach: { s: 50, anzahl: 1 }, zeile: { Durchschnitt: "10.833 s", "Langsamste 5 % ab": "51 s", Anzahl: 6, Summe: "65 s" } },
]) {
  test(`Die Vorgänge vor und nach einem Neustart zählen alle, auch wenn es wenige sind: ${lage}`, async () => {
    const zeilen = await rangliste([
      ...strecke("auftrag_bis_gewaehlt", [{ umMs: vor(3), ...davor }], { lebtBisMs: vor(2, 30) }),
      ...strecke("auftrag_bis_gewaehlt", [{ umMs: vor(2), ...danach }], { instanz: "b" }),
    ]);
    assert.deepEqual(zeilen, [{ Strecke: "Auftrag bis gewählt", ...zeile }]);
  });
}

for (const { lage, verlauf } of [
  { lage: "ohne Unterbrechung", verlauf: {} },
  { lage: "nach 10 Minuten Sendepause", verlauf: { sendepause: { vonMs: vor(12), bisMs: vor(11, 50) } } },
]) {
  test(`Lief im Zeitraum kein Vorgang, ist die Rangliste trotz 100 älterer leer: ${lage}`, async () => {
    assert.deepEqual(await rangliste(beide([HUNDERT_AELTERE], verlauf)), []);
  });
}

test("Das gewollte Warten von /mcp steht nicht in der Rangliste", async () => {
  const zeilen = await rangliste([
    ...strecke("auftrag_bis_gewaehlt", [{ umMs: vor(3), s: 3, anzahl: 2 }]),
    ...adresse("POST /mcp", [{ umMs: vor(3), ms: 60_000, anzahl: 5 }]),
    ...adresse("GET /mcp", [{ umMs: vor(3), ms: 60_000, anzahl: 5 }]),
  ]);
  assert.deepEqual(zeilen.map(({ Strecke }) => Strecke), ["Auftrag bis gewählt"]);
});

test("Abgelehnte Aufrufe der Bezahlseite (4xx, 429, 5xx) ändern ihre Zeile nicht", async () => {
  const abgelehnt = (statusklasse) => adresse(BEZAHLSEITE, [{ umMs: vor(2), ms: 9000, anzahl: 7 }], { statusklasse });
  const zeilen = await rangliste([...adresse(BEZAHLSEITE, [{ umMs: vor(2), ms: 800, anzahl: 6 }]), ...abgelehnt("4xx"), ...abgelehnt("429"), ...abgelehnt("5xx")]);
  assert.deepEqual(zeilen, [{ Strecke: "Bezahlseite öffnen", Durchschnitt: "0.8 s", "Langsamste 5 % ab": "0.975 s", Anzahl: 6, Summe: "4.8 s" }]);
});

test("Wer das Dashboard öffnet, sieht die Vorgänge der letzten 24 Stunden", async () => {
  const reihen = strecke("auftrag_bis_gewaehlt", [{ umMs: vor(25), s: 9, anzahl: 4 }, { umMs: vor(23), s: 3, anzahl: 2 }]);
  const zeilen = await zeige("Hier wartet der Kunde", { umgebung: "Produktion", reihen });
  assert.deepEqual(zeilen.map(({ Durchschnitt, Anzahl }) => ({ Durchschnitt, Anzahl })), [{ Durchschnitt: "3 s", Anzahl: 2 }]);
});

test("Wählt der Betreiber die letzten 3 Stunden, zählen nur deren Vorgänge", async () => {
  const zeilen = await rangliste(strecke("auftrag_bis_gewaehlt", [{ umMs: vor(5), s: 9, anzahl: 4 }, { umMs: vor(2), s: 3, anzahl: 2 }]), "3h");
  assert.deepEqual(zeilen.map(({ Durchschnitt, Anzahl }) => ({ Durchschnitt, Anzahl })), [{ Durchschnitt: "3 s", Anzahl: 2 }]);
});

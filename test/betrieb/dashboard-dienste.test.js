import assert from "node:assert/strict";
import { test } from "node:test";

import { anbieterReihen, DIENSTE, JETZT_MS } from "../last/grafana-welt.js";
import { PANELS, zeige } from "./dashboard-ansicht.js";

const MINUTE_MS = 60_000;
const vor = (stunden, minuten = 0) => JETZT_MS - (stunden * 60 + minuten) * MINUTE_MS;

const gemessen = (angaben) => anbieterReihen({ dienst: DIENSTE.produktion, lebtBisMs: JETZT_MS, ...angaben });
const waehlen = (aufrufe, verlauf = {}) => gemessen({ anbieter: "telnyx", vorgang: "anruf-waehlen", aufrufe, ...verlauf });
const rangliste = (reihen, zeitraum = "24h") => zeige("Daran liegt es", { umgebung: "Produktion", zeitraum, reihen });

test("„Daran liegt es“ zeigt je Dienst und Vorgang Durchschnitt, langsamste 5 %, Anzahl und Summe, den langsamsten oben", async () => {
  const zeilen = await rangliste([
    ...waehlen([{ umMs: vor(3), ms: 900, anzahl: 2 }]),
    ...gemessen({ anbieter: "anthropic", vorgang: "zusammenfassung", aufrufe: [{ umMs: vor(5), ms: 4000, anzahl: 1 }] }),
  ]);
  assert.deepEqual(zeilen, [
    { Dienst: "anthropic", Vorgang: "zusammenfassung", Durchschnitt: "4 s", "Langsamste 5 % ab": "9.625 s", Anzahl: 1, Summe: "4 s" },
    { Dienst: "telnyx", Vorgang: "anruf-waehlen", Durchschnitt: "0.9 s", "Langsamste 5 % ab": "0.975 s", Anzahl: 2, Summe: "1.8 s" },
  ]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Dienst", "Vorgang", "Durchschnitt", "Langsamste 5 % ab", "Anzahl", "Summe"], "Spalten von links nach rechts");
});

test("Zwei Vorgänge desselben Dienstes stehen in zwei Zeilen", async () => {
  const zeilen = await rangliste([
    ...gemessen({ anbieter: "telnyx", vorgang: "auflegen", aufrufe: [{ umMs: vor(2), ms: 200, anzahl: 5 }] }),
    ...waehlen([{ umMs: vor(3), ms: 900, anzahl: 2 }]),
  ]);
  assert.deepEqual(
    zeilen.map(({ Dienst, Vorgang, Durchschnitt, Anzahl }) => ({ Dienst, Vorgang, Durchschnitt, Anzahl })),
    [
      { Dienst: "telnyx", Vorgang: "anruf-waehlen", Durchschnitt: "0.9 s", Anzahl: 2 },
      { Dienst: "telnyx", Vorgang: "auflegen", Durchschnitt: "0.2 s", Anzahl: 5 },
    ],
  );
});

const HUNDERT_AELTERE = { umMs: vor(30), ms: 9000, anzahl: 100 };
const drei = (umMs) => ({ umMs, ms: 900, anzahl: 3 });

for (const { lage, reihen } of [
  { lage: "bei einem Neustart mitten im Zeitraum", reihen: [...waehlen([HUNDERT_AELTERE], { lebtBisMs: vor(12) }), ...waehlen([drei(vor(12)), drei(vor(2))], { instanz: "b" })] },
  { lage: "bei 70 Minuten Sendepause mitten im Zeitraum", reihen: waehlen([HUNDERT_AELTERE, drei(vor(11, 55)), drei(vor(2))], { sendepause: { vonMs: vor(12), bisMs: vor(10, 50) } }) },
  { lage: "bei 70 Minuten Sendepause über den Beginn des Zeitraums", reihen: waehlen([HUNDERT_AELTERE, drei(vor(10)), drei(vor(2))], { sendepause: { vonMs: vor(25, 5), bisMs: vor(23, 55) } }) },
]) {
  test(`Von 100 älteren und 6 Aufrufen im Zeitraum zählt „Daran liegt es“ genau die 6: ${lage}`, async () => {
    assert.deepEqual(await rangliste(reihen), [
      { Dienst: "telnyx", Vorgang: "anruf-waehlen", Durchschnitt: "0.9 s", "Langsamste 5 % ab": "0.975 s", Anzahl: 6, Summe: "5.4 s" },
    ]);
  });
}

test("Ein Aufruf vor und einer nach einem Neustart zählen in „Daran liegt es“ beide", async () => {
  const zeilen = await rangliste([
    ...waehlen([{ umMs: vor(3), ms: 900, anzahl: 1 }], { lebtBisMs: vor(2, 30) }),
    ...waehlen([{ umMs: vor(2), ms: 4000, anzahl: 1 }], { instanz: "b" }),
  ]);
  assert.deepEqual(zeilen, [{ Dienst: "telnyx", Vorgang: "anruf-waehlen", Durchschnitt: "2.45 s", "Langsamste 5 % ab": "9.25 s", Anzahl: 2, Summe: "4.9 s" }]);
});

test("Rief Hermes im Zeitraum keinen Dienst auf, ist „Daran liegt es“ trotz 100 älterer Aufrufe leer", async () => {
  assert.deepEqual(await rangliste(waehlen([HUNDERT_AELTERE])), []);
});

test("Wählt der Betreiber die letzten 3 Stunden, zählt „Daran liegt es“ nur deren Aufrufe", async () => {
  const zeilen = await rangliste(waehlen([{ umMs: vor(5), ms: 9000, anzahl: 4 }, { umMs: vor(2), ms: 900, anzahl: 2 }]), "3h");
  assert.deepEqual(zeilen.map(({ Durchschnitt, Anzahl }) => ({ Durchschnitt, Anzahl })), [{ Durchschnitt: "0.9 s", Anzahl: 2 }]);
});

test("Die Antwortzeiten stehen nur noch in den Tabellen: Ihre drei früheren Diagramme gibt es nicht mehr", () => {
  const entfallen = ["HTTP-Antwortzeit p95", "HTTP-Antwortzeit p95 je Route", "Anbieter-Dauer p95"];
  assert.deepEqual(PANELS.filter((titel) => entfallen.includes(titel)), []);
});

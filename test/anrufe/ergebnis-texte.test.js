import assert from "node:assert/strict";
import { test } from "node:test";

import { ergebnisTexte } from "../../src/begriffe/call-result.ts";

const FERTIG = Object.freeze({
  status: "completed",
  direction: "inbound",
  auswertung: null,
  summary: "The appointment moves to Thursday.",
  result: {
    reached: "person",
    counterpartyAnswer: { kind: "agreed", text: "The office holds the slot." },
    nextSteps: [
      { who: "customer", what: "Confirm the appointment.", until: "2026-12-28" },
      { who: null, what: "Send the documents.", until: null },
    ],
  },
});

for (const { fall, anruf, erwartet } of [
  {
    fall: "ein fertiges Ergebnis nennt Zusammenfassung, Antwort der Gegenseite und nächste Schritte in dieser Reihenfolge",
    anruf: FERTIG,
    erwartet: ["The appointment moves to Thursday.", "The office holds the slot.", "Confirm the appointment.", "Send the documents."],
  },
  {
    fall: "derselbe Text in Zusammenfassung und Schritt kommt nur einmal vor",
    anruf: { ...FERTIG, summary: "Send the documents.", result: { ...FERTIG.result, counterpartyAnswer: null } },
    erwartet: ["Send the documents.", "Confirm the appointment."],
  },
  {
    fall: "solange die Auswertung läuft, gibt es nichts zu übersetzen",
    anruf: { ...FERTIG, auswertung: "offen" },
    erwartet: [],
  },
  {
    fall: "war nur eine Mailbox dran, zählt eine gespeicherte Antwort der Gegenseite nicht",
    anruf: { ...FERTIG, result: { ...FERTIG.result, reached: "mailbox" } },
    erwartet: ["The appointment moves to Thursday.", "Confirm the appointment.", "Send the documents."],
  },
  {
    fall: "ein Anruf ohne Ergebnis hat keine Texte",
    anruf: { ...FERTIG, summary: null, result: null },
    erwartet: [],
  },
])
  test(`Zu übersetzende Texte eines Ergebnisses: ${fall}`, () => {
    assert.deepEqual(ergebnisTexte(anruf), erwartet);
  });

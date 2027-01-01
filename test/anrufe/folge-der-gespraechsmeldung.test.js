import assert from "node:assert/strict";
import { test } from "node:test";

import { folgeDerGespraechsmeldung } from "../../src/anrufe/gespraech-gemeldet.ts";

for (const { fall, anruf, folge } of [
  { fall: "zu keinem bekannten Anruf", anruf: null, folge: "uebergehen" },
  { fall: "zu einem laufenden Anruf", anruf: { status: "active", auswertung: null, gespraechGesichert: false }, folge: "spaeter" },
  { fall: "zu einem beendeten Anruf, dessen Ergebnis aussteht", anruf: { status: "completed", auswertung: "offen", gespraechGesichert: false }, folge: "verarbeiten" },
  { fall: "zu einem abgebrochenen Anruf, dessen Ergebnis aussteht", anruf: { status: "cancelled", auswertung: "offen", gespraechGesichert: false }, folge: "verarbeiten" },
  { fall: "zu einem gescheiterten Anruf, dessen Ergebnis aussteht", anruf: { status: "failed", auswertung: "offen", gespraechGesichert: false }, folge: "verarbeiten" },
  { fall: "zu einem Anruf, dessen Gespräch schon gesichert ist und bewertet wird", anruf: { status: "completed", auswertung: "offen", gespraechGesichert: true }, folge: "nur_kosten" },
  { fall: "zu einem Anruf mit fertigem Ergebnis", anruf: { status: "completed", auswertung: "fertig", gespraechGesichert: true }, folge: "nur_kosten" },
  { fall: "zu einem Anruf, für den keine Auswertung möglich ist", anruf: { status: "completed", auswertung: "nicht_moeglich", gespraechGesichert: false }, folge: "nur_kosten" },
  { fall: "zu einem Anruf, der kein Ergebnis erwartet", anruf: { status: "failed", auswertung: null, gespraechGesichert: false }, folge: "nur_kosten" },
])
  test(`Meldet ElevenLabs ein fertiges Gespräch ${fall}, ist die Folge „${folge}“`, () => {
    assert.equal(folgeDerGespraechsmeldung(anruf), folge);
  });

import assert from "node:assert/strict";
import { test } from "node:test";

import { elevenLabsAuftragGrund, meldetAlsNichtGestartet } from "../../src/begriffe/failure-reason.ts";

const TABELLE = [
  { antwort: "HTTP 422", status: 422, grund: "not-placed:start-422", sicherNichtGewaehlt: true },
  { antwort: "HTTP 407", status: 407, grund: "not-placed:start-407", sicherNichtGewaehlt: true },
  { antwort: "HTTP 408", status: 408, grund: "result-unknown:start-408", sicherNichtGewaehlt: false },
  { antwort: "HTTP 409", status: 409, grund: "not-placed:start-409", sicherNichtGewaehlt: true },
  { antwort: "HTTP 429", status: 429, grund: "at-capacity:start-429", sicherNichtGewaehlt: true },
  { antwort: "HTTP 504", status: 504, grund: "result-unknown:start-504", sicherNichtGewaehlt: false },
  { antwort: "HTTP 200 mit success false", status: 200, success: false, grund: "not-placed:start-rejected", sicherNichtGewaehlt: true },
  { antwort: "HTTP 200 ohne Gesprächskennung", status: 200, success: true, grund: "result-unknown:start-no-status", sicherNichtGewaehlt: false },
  { antwort: "keine Antwort (Zeitüberschreitung oder Netzfehler)", status: null, grund: "result-unknown:start-no-status", sicherNichtGewaehlt: false },
];

for (const { antwort, status, success, grund, sicherNichtGewaehlt } of TABELLE)
  test(`Scheitert der Auftrag an ElevenLabs, Antwort: ${antwort}, nennt der Anruf den Grund ${grund} und gilt als ${sicherNichtGewaehlt ? "sicher nicht gewählt" : "vielleicht gewählt"}`, () => {
    const ergebnis = elevenLabsAuftragGrund({ status, success });

    assert.deepEqual({ grund: ergebnis, sicherNichtGewaehlt: meldetAlsNichtGestartet(ergebnis) }, { grund, sicherNichtGewaehlt });
  });

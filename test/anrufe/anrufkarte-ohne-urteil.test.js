import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";

const KARTE = (await ausgelieferteWidgets()).call;
const ZUSAMMENFASSUNG = "Resumen.";
const NUR_MAILBOX = "Only a voicemail box was reached, no person.";
const KEINE_PERSON = "No person was reached.";
const INHALTSPRUEFUNG = "The call was ended by the voice service's content check.";
const DIENSTFEHLER = "The voice service ended the call because of an error.";
const ABGELEHNT = { kind: "declined", text: "Es gibt keinen Termin." };

const zeileBei = (felder) =>
  ergebniszeileDerKarte(KARTE, {
    ergebnis: { result_summary: ZUSAMMENFASSUNG, result_pending: false, failure_reason: null, reached: "person", counterparty_answer: null, ...felder },
  }).text;

for (const { fall, felder, satz } of [
  { fall: "nur eine Mailbox erreicht", felder: { reached: "mailbox" }, satz: NUR_MAILBOX },
  { fall: "keine Person erreicht", felder: { reached: "nobody" }, satz: KEINE_PERSON },
  { fall: "keine Person erreicht, weil niemand abnahm", felder: { reached: "nobody", failure_reason: "no-answer" }, satz: KEINE_PERSON },
  { fall: "von der Inhaltsprüfung beendet", felder: { failure_reason: "content-guardrail" }, satz: INHALTSPRUEFUNG },
  { fall: "vom Sprachdienst wegen eines Fehlers beendet", felder: { failure_reason: "provider-error", reached: null }, satz: DIENSTFEHLER },
  { fall: "von der Inhaltsprüfung beendet und nur eine Mailbox erreicht", felder: { failure_reason: "content-guardrail", reached: "mailbox" }, satz: INHALTSPRUEFUNG },
  { fall: "vom Sprachdienst beendet und keine Person erreicht", felder: { failure_reason: "provider-error", reached: "nobody" }, satz: DIENSTFEHLER },
])
  test(`Anrufkarte: ${fall} steht als ein Satz hinter der Zusammenfassung`, () => {
    assert.equal(zeileBei(felder), `${ZUSAMMENFASSUNG} ${satz}`);
  });

for (const { fall, felder } of [
  { fall: "wurde eine Person erreicht", felder: {} },
  { fall: "ist nicht bekannt, wer erreicht wurde", felder: { reached: null } },
  { fall: "hat die Gegenseite abgelehnt", felder: { counterparty_answer: ABGELEHNT } },
  { fall: "endete der Anruf aus einem anderen Grund", felder: { failure_reason: "budget-exhausted" } },
])
  test(`Anrufkarte: ${fall}, steht nur die Zusammenfassung da`, () => {
    assert.equal(zeileBei(felder), ZUSAMMENFASSUNG);
  });

test("Anrufkarte: solange die Auswertung läuft, steht nur dieser Hinweis da, noch kein Satz dazu, wer erreicht wurde", () => {
  assert.equal(zeileBei({ result_summary: null, result_pending: true, reached: "nobody" }), "Result being evaluated");
});

test("Anrufkarte: ist keine Auswertung möglich, steht kein Wartetext da", () => {
  assert.equal(zeileBei({ result_summary: null, reached: null }), "");
});

for (const { fall, grund, satz } of [
  { fall: "hat der Sprachdienst den Anruf wegen eines Fehlers beendet", grund: "provider-error", satz: DIENSTFEHLER },
  { fall: "hat die Inhaltsprüfung des Sprachdienstes den Anruf beendet", grund: "content-guardrail", satz: INHALTSPRUEFUNG },
])
  test(`Anrufkarte: ${fall}, steht dieser Grund auch ohne Zusammenfassung in der Zeile Ergebnis`, () => {
    const zeile = ergebniszeileDerKarte(KARTE, {
      status: "failed",
      ergebnis: { result_summary: null, result_pending: false, reached: null, failure_reason: grund },
    });
    assert.equal(zeile.text, satz);
    assert.equal(zeile.sichtbar, true, `die Zeile „Ergebnis“ mit dem Text „${satz}“ ist sichtbar`);
  });

test("Anrufkarte: ging nur ein Telefonmenü dran und hat der Kunde Zusammenfassungen ausgeschaltet, steht trotzdem da, dass keine Person erreicht wurde", () => {
  const zeile = ergebniszeileDerKarte(KARTE, {
    status: "completed",
    ergebnis: { result_summary: null, result_pending: false, reached: "nobody", failure_reason: null },
  });
  assert.equal(zeile.text, KEINE_PERSON);
  assert.equal(zeile.sichtbar, true, `die Zeile „Ergebnis“ mit dem Text „${KEINE_PERSON}“ ist sichtbar`);
});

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

test("Anrufkarte: es gibt keine Zeile Status und keinen Text, der den Anruf als erledigt, unbestätigt oder nicht erledigt bewertet", () => {
  assert.doesNotMatch(KARTE, /data-row="state"/, "die Karte hat noch eine Zeile für das Urteil");
  assert.doesNotMatch(KARTE, /Not done|Done, confirmed|Unconfirmed/, "die Karte bringt noch Texte für ein Urteil mit");
});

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

test("Anrufkarte: hat der Sprachdienst den Anruf wegen eines Fehlers beendet und gibt es keine Auswertung, steht trotzdem dieser Grund in der Zeile Ergebnis", () => {
  const zeile = ergebniszeileDerKarte(KARTE, {
    ergebnis: { result_summary: null, result_pending: false, reached: null, failure_reason: "provider-error" },
  });
  assert.equal(zeile.sichtbar, true, "die Zeile Ergebnis ist sichtbar");
  assert.equal(zeile.text, "The voice service ended the call because of an error.");
});

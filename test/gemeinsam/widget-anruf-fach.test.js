import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const KARTE = (await ausgelieferteWidgets()).call;
const ANRUF = { call_id: "anruf_karte", recipient_name: "Praxis Weber", objective: "Termin am Freitag" };
const OHNE_NAMEN = { call_id: "anruf_karte", objective: "Termin am Freitag" };
const HERMES_FRAGT = { role: "agent", text: "Haben Sie am Freitag etwas frei?" };
const GEGENSTELLE_ANTWORTET = { role: "counterparty", text: "Ja, um zehn." };
const GESPRAECH = { ...ANRUF, status: "in_progress", last_transcript_lines: [HERMES_FRAGT, GEGENSTELLE_ANTWORTET] };
const ENDE = { ...ANRUF, status: "completed", last_transcript_lines: [] };
const NICHT_ERREICHT = { ...ANRUF, status: "failed", failure_reason: "no-answer", last_transcript_lines: [] };
const ERGEBNIS = { call_id: "anruf_karte", result_summary: "Freitag um zehn ist gebucht.", result_pending: false, reached: "person", counterparty_answer: { kind: "agreed", text: "Freitag um zehn passt." } };
const OHNE_INHALT = { call_id: "anruf_karte", result_summary: null, result_pending: false, reached: "person", counterparty_answer: null, next_steps: [], no_next_steps: false };
const WIRD_AUSGEWERTET = { call_id: "anruf_karte", result_summary: null, result_pending: true };

for (const { fall, meldungen, fach } of [
  { fall: "In der Warteschlange steht der Auftrag im Fach", meldungen: [{ ...ANRUF, status: "queued" }], fach: ["Assignment", "Termin am Freitag"] },
  { fall: "Beim Wählen steht der Auftrag im Fach", meldungen: [{ ...ANRUF, status: "dialing" }], fach: ["Assignment", "Termin am Freitag"] },
  { fall: "Hat im Gespräch noch niemand etwas gesagt, bleibt der Auftrag stehen", meldungen: [{ ...ANRUF, status: "in_progress", last_transcript_lines: [] }], fach: ["Assignment", "Termin am Freitag"] },
  { fall: "Spricht Hermes, steht nur sein Satz mit „Hermes“ darüber im Fach", meldungen: [{ ...ANRUF, status: "in_progress", last_transcript_lines: [HERMES_FRAGT] }], fach: ["Hermes", "Haben Sie am Freitag etwas frei?"] },
  { fall: "Antwortet die Gegenstelle, ersetzt ihr Satz den von Hermes, und ihr Name steht darüber", meldungen: [GESPRAECH], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Hat die Gegenstelle keinen Namen, steht „Other party“ über ihrem Satz", meldungen: [{ ...GESPRAECH, recipient_name: null }], fach: ["Other party", "Ja, um zehn."] },
  { fall: "Nach dem Ende bleibt der letzte Satz stehen, bis das Ergebnis da ist", meldungen: [GESPRAECH, ENDE], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Endet der Anruf ohne einen Satz, bleibt der Auftrag stehen, bis das Ergebnis da ist", meldungen: [{ ...ANRUF, status: "dialing" }, ENDE], fach: ["Assignment", "Termin am Freitag"] },
  { fall: "Wird das Ergebnis noch ausgewertet, steht das statt des letzten Satzes da", meldungen: [GESPRAECH, ENDE, WIRD_AUSGEWERTET], fach: ["Result being evaluated"] },
  { fall: "Das Ergebnis ersetzt den letzten Satz, darunter steht die Antwort der Gegenseite ohne Anführungszeichen", meldungen: [GESPRAECH, ENDE, ERGEBNIS], fach: ["Freitag um zehn ist gebucht.", "Freitag um zehn passt."] },
  { fall: "Ging nur eine Mailbox dran, steht das klein beim Ergebnis", meldungen: [GESPRAECH, ENDE, { ...ERGEBNIS, reached: "mailbox", counterparty_answer: null }], fach: ["Only a voicemail box", "Freitag um zehn ist gebucht."] },
  { fall: "Nennt die Überschrift keinen Namen, steht beim Ergebnis, dass eine Person erreicht wurde", meldungen: [{ ...OHNE_NAMEN, status: "completed" }, { ...ERGEBNIS, counterparty_answer: null }], fach: ["A person", "Freitag um zehn ist gebucht."] },
  { fall: "Nimmt niemand ab, steht der Grund statt des Auftrags im Fach", meldungen: [{ ...ANRUF, status: "dialing" }, NICHT_ERREICHT], fach: ["Reason", "No answer"] },
  { fall: "Beendet die Inhaltsprüfung das Gespräch, steht das als Satz beim Ergebnis und nicht zusätzlich als Grund", meldungen: [GESPRAECH, { ...ENDE, failure_reason: "content-guardrail" }, { ...ERGEBNIS, counterparty_answer: null, failure_reason: "content-guardrail" }], fach: ["Freitag um zehn ist gebucht. The call was ended by the voice service's content check."] },
  { fall: "Hat das Ergebnis nach einem Gespräch nichts zu zeigen, bleibt der letzte Satz stehen", meldungen: [GESPRAECH, ENDE, OHNE_INHALT], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Hat das Ergebnis nichts zu zeigen und ist nicht bekannt, wer erreicht wurde, bleibt der letzte Satz stehen", meldungen: [GESPRAECH, ENDE, { ...OHNE_INHALT, reached: null }], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Endet die Auswertung ohne Inhalt, kommt der letzte Satz zurück", meldungen: [GESPRAECH, ENDE, WIRD_AUSGEWERTET, OHNE_INHALT], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Hat das Ergebnis nichts zu zeigen und fiel kein Satz, bleibt der Auftrag stehen", meldungen: [{ ...ANRUF, status: "dialing" }, ENDE, OHNE_INHALT], fach: ["Assignment", "Termin am Freitag"] },
  { fall: "Scheitert der Anruf ohne Grund und hat das Ergebnis nichts zu zeigen, bleibt der Auftrag stehen", meldungen: [{ ...ANRUF, status: "dialing" }, { ...NICHT_ERREICHT, failure_reason: null }, { ...OHNE_INHALT, reached: null }], fach: ["Assignment", "Termin am Freitag"] },
]) {
  test(`Anrufkarte: ${fall}`, () => {
    const karte = anrufkarte(KARTE);
    for (const structuredContent of meldungen) karte.melde({ structuredContent });
    assert.deepEqual(karte.fach(), fach);
  });
}

test("Anrufkarte: Bringt das Ergebnis nur nächste Schritte, bleibt der letzte Satz stehen, und der Knopf zeigt die Schritte", () => {
  const karte = anrufkarte(KARTE);
  const schritt = { who: "counterparty", what: "Bestätigung schicken", until: null };
  for (const structuredContent of [GESPRAECH, ENDE, { ...OHNE_INHALT, next_steps: [schritt] }]) karte.melde({ structuredContent });
  assert.deepEqual(karte.fach(), ["Praxis Weber", "Ja, um zehn."]);
  assert.deepEqual(karte.fussRechts().knopf, ["1 next step"]);
  karte.schalteSchritteUm();
  assert.equal(karte.sichtbar("next_steps"), true, "Die nächsten Schritte sind ausgeblendet");
  assert.match(karte.text("[data-next-steps]"), /Bestätigung schicken/);
});

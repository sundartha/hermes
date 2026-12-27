import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufkarte, ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";

const KARTE = (await ausgelieferteWidgets()).call;
const ZUSAMMENFASSUNG = "Resumen.";
const INHALTSPRUEFUNG = "The call was ended by the voice service's content check.";
const DIENSTFEHLER = "The voice service ended the call because of an error.";
const ABGELEHNT = { kind: "declined", text: "Es gibt keinen Termin." };

const karteBei = (felder) =>
  ergebniszeileDerKarte(KARTE, {
    ergebnis: { result_summary: ZUSAMMENFASSUNG, result_pending: false, failure_reason: null, reached: "person", counterparty_answer: null, ...felder },
  });
const zeileBei = (felder) => karteBei(felder).text;

for (const { fall, felder, satz } of [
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
  { fall: "wurde nur eine Mailbox erreicht", felder: { reached: "mailbox" } },
  { fall: "wurde niemand erreicht", felder: { reached: "nobody" } },
  { fall: "ist nicht bekannt, wer erreicht wurde", felder: { reached: null } },
  { fall: "hat die Gegenseite abgelehnt", felder: { counterparty_answer: ABGELEHNT } },
  { fall: "endete der Anruf aus einem anderen Grund", felder: { failure_reason: "budget-exhausted" } },
])
  test(`Anrufkarte: ${fall}, steht nur die Zusammenfassung da`, () => {
    assert.equal(zeileBei(felder), ZUSAMMENFASSUNG);
  });

for (const { reached, erwartet } of [
  { reached: "person", erwartet: "A person" },
  { reached: "mailbox", erwartet: "Only a voicemail box" },
  { reached: "nobody", erwartet: "Nobody" },
  { reached: null, erwartet: "nicht zu sehen" },
  { reached: "toString", erwartet: "nicht zu sehen" },
])
  test(`Anrufkarte: meldet Hermes als erreicht „${reached}“, steht in der Zeile „Erreicht“: ${erwartet}`, () => {
    assert.equal(karteBei({ reached }).erreicht, erwartet);
  });

test("Anrufkarte: solange die Auswertung läuft, steht nur dieser Hinweis da, noch nicht, wer erreicht wurde", () => {
  const { text, erreicht } = karteBei({ result_summary: null, result_pending: true, reached: "nobody" });
  assert.deepEqual({ text, erreicht }, { text: "Result being evaluated", erreicht: "nicht zu sehen" });
});

for (const { reached, kopf } of [
  { reached: "person", kopf: "The call has ended." },
  { reached: "mailbox", kopf: "The call has ended." },
  { reached: "nobody", kopf: "Nobody picked up." },
])
  test(`Anrufkarte: ist der Anruf gescheitert und Hermes meldet als erreicht „${reached}“, heißt der Kopf „${kopf}“`, () => {
    const karte = anrufkarte(KARTE);
    karte.melde({ structuredContent: { call_id: "anruf_karte", status: "failed", failure_reason: "provider-error" } });
    karte.melde({ structuredContent: { call_id: "anruf_karte", result_summary: ZUSAMMENFASSUNG, result_pending: false, reached, next_steps: [], no_next_steps: true } });
    assert.equal(karte.text("[data-hud-phase]"), kopf);
  });

for (const reached of ["nobody", "mailbox", null])
  test(`Anrufkarte: ist keine Auswertung möglich und Hermes meldet als erreicht „${reached}“, fehlt die Zeile „Ergebnis“, statt leer dazustehen`, () => {
    assert.equal(karteBei({ result_summary: null, reached }).sichtbar, false);
  });

for (const status of ["completed", "failed"])
  test(`Anrufkarte: hat der Sprachdienst den Anruf beendet (${status}) und es gibt keine Zusammenfassung, steht dieser Grund in der Zeile „Ergebnis“`, () => {
    const { sichtbar, text } = ergebniszeileDerKarte(KARTE, {
      status,
      ergebnis: { result_summary: null, result_pending: false, failure_reason: "provider-error", reached: null, counterparty_answer: null, next_steps: [], no_next_steps: false },
    });
    assert.deepEqual({ sichtbar, text }, { sichtbar: true, text: DIENSTFEHLER });
  });

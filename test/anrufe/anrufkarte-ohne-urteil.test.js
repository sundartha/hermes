import assert from "node:assert/strict";
import { test } from "node:test";

import { ergebnisVorbefuellung } from "../../src/i18n/eingang.ts";
import { ERGEBNIS_SAETZE } from "../../src/ui/widgets/gemeinsam/woerterbuch.ts";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufkarte, fachNachDemErgebnis } from "../helpers/anrufkarte-ergebniszeile.js";

const KARTE = (await ausgelieferteWidgets()).call;
const ZUSAMMENFASSUNG = "Resumen.";
const INHALTSPRUEFUNG = "The call was ended by the voice service's content check.";
const DIENSTFEHLER = "The voice service ended the call because of an error.";
const ABGELEHNT = { kind: "declined", text: "Es gibt keinen Termin." };

const fachBei = (felder, status, meta) =>
  fachNachDemErgebnis(KARTE, {
    status,
    meta,
    ergebnis: { result_summary: ZUSAMMENFASSUNG, result_pending: false, failure_reason: null, reached: "person", counterparty_answer: null, ...felder },
  });

for (const { fall, felder, fach } of [
  { fall: "wurde eine Person erreicht", felder: {}, fach: ["A person", ZUSAMMENFASSUNG] },
  { fall: "wurde nur eine Mailbox erreicht", felder: { reached: "mailbox" }, fach: ["Only a voicemail box", ZUSAMMENFASSUNG] },
  { fall: "wurde niemand erreicht", felder: { reached: "nobody" }, fach: ["Nobody", ZUSAMMENFASSUNG] },
  { fall: "ist nicht bekannt, wer erreicht wurde", felder: { reached: null }, fach: [ZUSAMMENFASSUNG] },
  { fall: "meldet Hermes als erreicht ein unbekanntes Wort", felder: { reached: "toString" }, fach: [ZUSAMMENFASSUNG] },
  { fall: "hat die Gegenseite abgelehnt", felder: { counterparty_answer: ABGELEHNT }, fach: ["A person", ZUSAMMENFASSUNG, "Es gibt keinen Termin."] },
  { fall: "endete der Anruf aus einem anderen Grund", felder: { failure_reason: "budget-exhausted" }, fach: ["A person", ZUSAMMENFASSUNG] },
  { fall: "hat die Inhaltsprüfung den Anruf beendet", felder: { failure_reason: "content-guardrail" }, fach: ["A person", `${ZUSAMMENFASSUNG} ${INHALTSPRUEFUNG}`] },
  { fall: "hat der Sprachdienst den Anruf wegen eines Fehlers beendet", felder: { failure_reason: "provider-error", reached: null }, fach: [`${ZUSAMMENFASSUNG} ${DIENSTFEHLER}`] },
  { fall: "hat die Inhaltsprüfung den Anruf bei einer Mailbox beendet", felder: { failure_reason: "content-guardrail", reached: "mailbox" }, fach: ["Only a voicemail box", `${ZUSAMMENFASSUNG} ${INHALTSPRUEFUNG}`] },
  { fall: "hat der Sprachdienst den Anruf beendet und wurde niemand erreicht", felder: { failure_reason: "provider-error", reached: "nobody" }, fach: ["Nobody", `${ZUSAMMENFASSUNG} ${DIENSTFEHLER}`] },
  { fall: "läuft die Auswertung noch", felder: { result_summary: null, result_pending: true, reached: "nobody" }, fach: ["Result being evaluated"] },
  { fall: "gibt es keine Zusammenfassung und wurde nur eine Mailbox erreicht", felder: { result_summary: null, reached: "mailbox" }, fach: ["Only a voicemail box"] },
  { fall: "ging nur ein Telefonmenü dran und sind Zusammenfassungen ausgeschaltet", felder: { result_summary: null, reached: "nobody" }, fach: ["Nobody"] },
  { fall: "gibt es keine Zusammenfassung, ist nicht bekannt, wer erreicht wurde, und kennt die Karte weder Auftrag noch Gespräch", felder: { result_summary: null, reached: null }, fach: [] },
  { fall: "hat der Sprachdienst das Gespräch ohne Zusammenfassung beendet", felder: { result_summary: null, reached: null, failure_reason: "provider-error" }, fach: [DIENSTFEHLER] },
])
  test(`Anrufkarte nach einem beendeten Anruf: ${fall}, steht im Fach ${fach.length > 0 ? fach.join(" / ") : "nichts, auch kein Strich"}`, () => {
    assert.deepEqual(fachBei(felder, "completed"), fach);
  });

for (const { fall, grund, satz } of [
  { fall: "der Sprachdienst den Anruf wegen eines Fehlers beendet", grund: "provider-error", satz: DIENSTFEHLER },
  { fall: "die Inhaltsprüfung des Sprachdienstes den Anruf beendet", grund: "content-guardrail", satz: INHALTSPRUEFUNG },
])
  test(`Anrufkarte: ist der Anruf gescheitert, weil ${fall} hat, steht dieser Satz auch ohne Zusammenfassung im Fach`, () => {
    const fach = fachBei({ result_summary: null, reached: null, failure_reason: grund }, "failed");
    assert.ok(fach.includes(satz), `Im Fach steht ${JSON.stringify(fach)}`);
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

const BESCHRIFTUNGEN = ergebnisVorbefuellung(ERGEBNIS_SAETZE);

for (const { sprache, felder, fach } of [
  { sprache: "de", felder: { reached: "person" }, fach: ["Eine Person", "Resumen."] },
  { sprache: "de", felder: { reached: "mailbox" }, fach: ["Nur eine Mailbox", "Resumen."] },
  { sprache: "de", felder: { reached: "nobody" }, fach: ["Niemand", "Resumen."] },
  { sprache: "de", felder: { failure_reason: "content-guardrail" }, fach: ["Eine Person", "Resumen. Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet."] },
  { sprache: "de", felder: { failure_reason: "provider-error" }, fach: ["Eine Person", "Resumen. Der Sprachdienst hat den Anruf wegen eines Fehlers beendet."] },
  { sprache: "fr", felder: { reached: "person" }, fach: ["Une personne", "Resumen."] },
  { sprache: "fr", felder: { reached: "mailbox" }, fach: ["Seulement une messagerie vocale", "Resumen."] },
  { sprache: "fr", felder: { reached: "nobody" }, fach: ["Personne", "Resumen."] },
  { sprache: "fr", felder: { failure_reason: "content-guardrail" }, fach: ["Une personne", "Resumen. L'appel a été interrompu par le contrôle de contenu du service vocal."] },
  { sprache: "fr", felder: { failure_reason: "provider-error" }, fach: ["Une personne", "Resumen. Le service vocal a interrompu l'appel à cause d'une erreur."] },
])
  test(`Anrufkarte in ${sprache} nach einem beendeten Anruf: im Fach steht ${fach.join(" / ")}`, () => {
    assert.deepEqual(fachBei(felder, "completed", { "hermes/locale": sprache, "hermes/labels": BESCHRIFTUNGEN[sprache] }), fach);
  });

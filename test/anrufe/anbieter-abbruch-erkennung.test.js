import assert from "node:assert/strict";
import { test } from "node:test";

import * as fehlergrund from "../../src/begriffe/failure-reason.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const ANGENOMMEN_S = 23;
const SCHUTZREGEL_TEXT = "Conversation was stopped because the 'Religion and Politics' guardrail was triggered";

function anbieterAbbruchGrund(eingabe) {
  assert.equal(
    typeof fehlergrund.anbieterAbbruchGrund,
    "function",
    "failure-reason.ts bietet die reine Erkennung anbieterAbbruchGrund({ status, metadata }) an",
  );
  return fehlergrund.anbieterAbbruchGrund(eingabe);
}

const ERKENNUNG = [
  ["done, angenommen, Schutzregel-Satz", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } }, "content-guardrail"],
  ["done, angenommen, GUARDRAIL in Grossbuchstaben", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "GUARDRAIL" } }, "content-guardrail"],
  ["failed, angenommen, Schutzregel-Satz", { status: "failed", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } }, "content-guardrail"],
  ["failed, angenommen, anderer Fehler", { status: "failed", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "Something broke" } }, "provider-error"],
  ["done, angenommen, Client disconnected", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "Client disconnected: 1000" } }, null],
  ["done, angenommen, leerer Endgrund", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "" } }, null],
  ["failed, nicht angenommen", { status: "failed", metadata: { call_duration_secs: 0 } }, null],
  ["failed, nicht angenommen, Schutzregel-Satz", { status: "failed", metadata: { call_duration_secs: 0, termination_reason: SCHUTZREGEL_TEXT } }, null],
  ["failed ohne metadata", { status: "failed" }, null],
  ["done mit leerem metadata", { status: "done", metadata: {} }, null],
  ["failed, unendliche Dauer aus JSON 1e999", { status: "failed", metadata: { call_duration_secs: Infinity, termination_reason: SCHUTZREGEL_TEXT } }, null],
];

for (const [name, eingabe, erwartet] of ERKENNUNG) {
  test(`7656 K8: Erkennung des Anbieter-Abbruchs - ${name} ergibt ${String(erwartet)}`, () => {
    assert.equal(anbieterAbbruchGrund(eingabe), erwartet, `erwartet ${String(erwartet)} fuer ${JSON.stringify(eingabe)}`);
  });
}

test("7656 K8: die Erkennung gibt nie den Anbieter-Text zurueck, nur ein festes Token", () => {
  const grund = anbieterAbbruchGrund({ status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } });
  assert.ok(!String(grund).includes("Religion"), `kein Anbieter-Freitext im Grund: ${grund}`);
});

const ZIELNUMMER = "+4915112345678";

const PHRASE_IN_BENACHRICHTIGUNG = {
  "content-guardrail": {
    de: "die Inhaltsprüfung des Sprachdienstes hat den Anruf beendet",
    en: "the voice service's content check ended the call",
    fr: "le contrôle de contenu du service vocal a interrompu l'appel",
  },
  "provider-error": {
    de: "der Sprachdienst hat den Anruf wegen eines Fehlers beendet",
    en: "the voice service ended the call because of an error",
    fr: "le service vocal a interrompu l'appel à cause d'une erreur",
  },
};

for (const [grund, phrasen] of Object.entries(PHRASE_IN_BENACHRICHTIGUNG)) {
  for (const [sprache, phrase] of Object.entries(phrasen)) {
    test(`7656 K3/K4: Benachrichtigung fehlgeschlagen (${sprache}) mit Grund ${grund} nennt die feste Phrase`, () => {
      const text = LOCALES[sprache].postCall.statusBody(ZIELNUMMER, "failed", grund);
      assert.ok(text.includes(phrase), `die Benachrichtigung (${sprache}) nennt fuer ${grund} die Phrase "${phrase}", war: ${text}`);
    });
  }
}

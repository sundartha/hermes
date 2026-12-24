import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCALES, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";

const OWNER = "Jonas Beispiel";

test("P11-1 jede unterstuetzte Sprache traegt die Beschriftungen der Zusammenfassung", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const p = LOCALES[lang].prompt;
    assert.ok(p, `${lang}: locale.prompt fehlt`);
    for (const f of ["directionLabel", "goalLabel", "callDateLabel", "transcriptLabel", "agentRole", "callerRole"]) {
      assert.equal(typeof p.summaryInput[f], "string", `${lang}: prompt.summaryInput.${f} ist kein String`);
    }
  }
});

test("P11-9 jedes Locale traegt eine funktionale, nicht-leere disclosure mit ownerName", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    assert.equal(typeof LOCALES[lang].disclosure, "function", `${lang}: disclosure fehlt`);
    const text = LOCALES[lang].disclosure(OWNER);
    assert.ok(text.length > 0, `${lang}: disclosure ist leer`);
    assert.ok(text.includes(OWNER), `${lang}: disclosure nennt nicht den ownerName`);
  }
});

const ENTFALLEN = [
  "endCallWait",
  "unknownTool",
  "takeMessageResult",
  "takeMessageDuplicateResult",
  "openingBootstrap",
  "silentTurn",
  "consultAnswered",
  "consultPending",
  "lookUpDeclined",
  "lookUpResult",
];
const BLEIBT = [
  "openingQuestionNotice",
  "consultDeclined",
  "consultTimeout",
  "lookUpFactsFrame",
  "lookUpDeclinedSpoken",
  "lookUpUnavailable",
];

test("Sprachdateien: die entfallenen turnControl-Texte fehlen, die lebenden bleiben", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const turnControl = LOCALES[lang].prompt.turnControl;
    for (const schluessel of ENTFALLEN) {
      assert.equal(schluessel in turnControl, false, `${lang}: ${schluessel}`);
    }
    for (const schluessel of BLEIBT) {
      assert.ok(schluessel in turnControl, `${lang}: ${schluessel}`);
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { offenlegungssatz } from "../../src/begriffe/anrufstart.ts";
import { localeFor } from "../../src/i18n/locales.ts";

const OWNER_NAME = "Jonas Beispiel";

const KI_JE_SPRACHE = { de: /\bKI\b/, en: /\bAI\b/, fr: /\bIA\b/ };

for (const [sprache, ki] of Object.entries(KI_JE_SPRACHE)) {
  test(`Offenlegung (${sprache}): Der Satz sagt, dass eine KI anruft und in wessen Auftrag`, () => {
    const satz = offenlegungssatz(localeFor(sprache), OWNER_NAME);
    assert.match(satz, ki, `der Angerufene erfährt nicht, dass eine KI spricht: ${satz}`);
    assert.ok(satz.includes(OWNER_NAME), `der Angerufene erfährt nicht, für wen die KI anruft: ${satz}`);
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";

import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN, mehrverbrauch, quotaUsedPercent } from "../src/lib/subscribe.js";
import { withLang } from "./lang-helper.js";

test("quotaUsedPercent: verbrauchter Anteil in Prozent, gerundet", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 93, includedMinutes: 120 }), 23);
  assert.equal(quotaUsedPercent({ remainingMinutes: 120, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 120 }), 100);
});

test("quotaUsedPercent: kein Kontingent -> 0 (der Aufrufer rendert den Balken ohnehin nicht)", () => {
  assert.equal(quotaUsedPercent(null), 0);
  assert.equal(quotaUsedPercent(undefined), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 0 }), 0);
});

test("quotaUsedPercent: geklemmt auf [0,100] gegen inkonsistente Server-Werte", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 150, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: -10, includedMinutes: 120 }), 100);
});

test("§ 312k: Der Kündigungsknopf trägt auf Deutsch und Englisch genau seinen Wortlaut", () => {
  assert.equal(CANCEL_BUTTON_LABEL, "Verträge hier kündigen");
  assert.equal(CANCEL_BUTTON_LABEL_EN, "Cancel contracts here");
});

for (const { lang, talkedMinutes, usedMinutes, sentence } of [
  { lang: "de", talkedMinutes: 4, usedMinutes: 12, sentence: "4 Minuten gesprochen, 12 Minuten verbraucht" },
  { lang: "de", talkedMinutes: 1, usedMinutes: 3, sentence: "1 Minute gesprochen, 3 Minuten verbraucht" },
  { lang: "de", talkedMinutes: 4, usedMinutes: 4, sentence: "" },
  { lang: "de", talkedMinutes: 0, usedMinutes: 0, sentence: "" },
  { lang: "en", talkedMinutes: 4, usedMinutes: 12, sentence: "4 minutes talked, 12 minutes used" },
  { lang: "en", talkedMinutes: 1, usedMinutes: 3, sentence: "1 minute talked, 3 minutes used" },
  { lang: "en", talkedMinutes: 4, usedMinutes: 4, sentence: "" },
  { lang: "en", talkedMinutes: 0, usedMinutes: 0, sentence: "" },
]) {
  test(`${lang}: Bei ${talkedMinutes} gesprochenen und ${usedMinutes} verbrauchten Minuten ist der Satz zum Mehrverbrauch „${sentence}“`, () => {
    withLang(lang, () => assert.equal(mehrverbrauch({ talkedMinutes, usedMinutes }), sentence));
  });
}

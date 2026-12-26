import { test } from "node:test";
import assert from "node:assert/strict";

import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN, quotaUsedPercent } from "../src/lib/subscribe.js";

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

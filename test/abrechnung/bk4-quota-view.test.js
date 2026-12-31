import { test } from "node:test";
import assert from "node:assert/strict";
import { quotaView } from "../../src/billing/eingang.ts";
import { kontingentAus } from "../helpers/freie-minuten.js";

const MS_PER_SECOND = 1000;
const PERIOD_END_SEC = Date.UTC(2026, 6, 15) / MS_PER_SECOND;
const MINUTEN_JE_TARIF = kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PRO: "120" });

const quotaA = (usedMinutes, { planSlug = "starter", currentPeriodEnd = PERIOD_END_SEC, minutenJeTarif = MINUTEN_JE_TARIF } = {}) =>
  quotaView({ usedMinutes, planSlug, currentPeriodEnd, minutenJeTarif });

test("(1) frischer starter ohne gebuchte Minuten -> volles Kontingent", () => {
  assert.deepEqual(quotaA(0), {
    includedMinutes: 30,
    usedMinutes: 0,
    remainingMinutes: 30,
    exhausted: false,
  });
});

test("(3) Ueberverbrauch klemmt remaining auf 0 (nie negativ)", () => {
  assert.deepEqual(quotaA(35), {
    includedMinutes: 30,
    usedMinutes: 35,
    remainingMinutes: 0,
    exhausted: true,
  });
});

test("(14) includedMinutes kommt aus der Einstellung MINUTEN_STARTER, nicht aus dem Tarifkatalog", () => {
  assert.deepEqual(
    quotaA(13, { minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "45", MINUTEN_PRO: "120" }) }),
    { includedMinutes: 45, usedMinutes: 13, remainingMinutes: 32, exhausted: false },
    "Einstellung starter=45: Kontingent 45, Rest 45 - 13",
  );
});

test("(15) includedMinutes des Tarifs business kommt aus der Einstellung MINUTEN_PRO", () => {
  assert.deepEqual(
    quotaA(100, { planSlug: "business", minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "500", MINUTEN_PRO: "100" }) }),
    { includedMinutes: 100, usedMinutes: 100, remainingMinutes: 0, exhausted: true },
    "Einstellung business=100: Kontingent 100, 100 gebucht, erschoepft",
  );
});

test("(16) fehlt die Einstellung fuer den Tarif, ist das Kontingent 0 (fail-closed)", () => {
  assert.deepEqual(
    quotaA(0, { minutenJeTarif: kontingentAus({ MINUTEN_PRO: "120" }) }),
    { includedMinutes: 0, usedMinutes: 0, remainingMinutes: 0, exhausted: true },
    "ohne Einstellung starter: Kontingent 0, gesperrt",
  );
});

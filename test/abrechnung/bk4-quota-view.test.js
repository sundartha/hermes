import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  recordUsageEvent,
  voiceMinutesUsedSince,
} from "../../src/store/state-ops.js";
import { quotaView } from "../../src/billing/eingang.ts";
import { restminuten } from "../../src/billing/restminuten.ts";
import { resolvePeriodStartIso } from "../../src/begriffe/period.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const MS_PER_SECOND = 1000;
const PERIOD_END_SEC = Date.UTC(2026, 6, 15) / MS_PER_SECOND;
const IN_WINDOW = "2026-06-20T10:00:00.000Z";
const OUT_OF_WINDOW = "2026-05-01T10:00:00.000Z";
const TENANT_A = "t_a";
const TENANT_B = "t_b";
const MINUTEN_JE_TARIF = Object.freeze({ starter: 30, business: 120 });

function seedVoice(s, { tenantId = TENANT_A, quantity, occurredAt = IN_WINDOW, sent = false }) {
  const e = recordUsageEvent(s, {
    tenantId,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity,
    costCents: 0,
  });
  e.occurredAt = occurredAt;
  e.stripeMeterSent = sent;
  return e;
}

function seedKind(s, { tenantId = TENANT_A, kind, quantity, occurredAt = IN_WINDOW }) {
  const e = recordUsageEvent(s, { tenantId, kind, quantity, costCents: 0 });
  e.occurredAt = occurredAt;
  return e;
}

const quotaA = (s, { planSlug = "starter", currentPeriodEnd = PERIOD_END_SEC, minutenJeTarif = MINUTEN_JE_TARIF } = {}) =>
  quotaView(s, { tenantId: TENANT_A, planSlug, currentPeriodEnd, minutenJeTarif });

test("(1) frischer starter ohne Events -> volles Kontingent", () => {
  const s = makeDefaultState();
  assert.deepEqual(quotaA(s), {
    includedMinutes: 30,
    usedMinutes: 0,
    remainingMinutes: 30,
    exhausted: false,
  });
});

test("(2) Teilverbrauch summiert die Minuten im Fenster", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 5 });
  seedVoice(s, { quantity: 8 });
  assert.deepEqual(quotaA(s), {
    includedMinutes: 30,
    usedMinutes: 13,
    remainingMinutes: 17,
    exhausted: false,
  });
});

test("(3) Ueberverbrauch klemmt remaining auf 0 (nie negativ)", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 20 });
  seedVoice(s, { quantity: 15 });
  assert.deepEqual(quotaA(s), {
    includedMinutes: 30,
    usedMinutes: 35,
    remainingMinutes: 0,
    exhausted: true,
  });
});

test("(4) Out-of-window-Events zaehlen nicht (Periode greift)", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 10, occurredAt: IN_WINDOW });
  seedVoice(s, { quantity: 99, occurredAt: OUT_OF_WINDOW });
  assert.equal(quotaA(s).usedMinutes, 10);
});

test("(5) Tenant-Isolation: fremder Verbrauch beeinflusst das eigene Kontingent nicht", () => {
  const s = makeDefaultState();
  seedVoice(s, { tenantId: TENANT_B, quantity: 50 });
  assert.deepEqual(quotaA(s), {
    includedMinutes: 30,
    usedMinutes: 0,
    remainingMinutes: 30,
    exhausted: false,
  });
});

test("(6) kind-Isolation: nur voice_minute zaehlt", () => {
  const s = makeDefaultState();
  seedKind(s, { kind: USAGE_EVENT_KIND.AI_TOKEN, quantity: 100 });
  seedKind(s, { kind: USAGE_EVENT_KIND.SMS, quantity: 7 });
  seedKind(s, { kind: USAGE_EVENT_KIND.NUMBER_MONTH, quantity: 1 });
  assert.equal(quotaA(s).usedMinutes, 0);
});

test("(7) bereits geflushte Events (stripeMeterSent) zaehlen weiter (Flush != Periode)", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 12, sent: true });
  assert.equal(quotaA(s).usedMinutes, 12);
});

test("(8) unbekannter/fehlender Plan -> null (Leerzustand)", () => {
  const s = makeDefaultState();
  assert.equal(
    quotaView(s, { tenantId: TENANT_A, planSlug: "gold", currentPeriodEnd: PERIOD_END_SEC, minutenJeTarif: MINUTEN_JE_TARIF }),
    null,
  );
  assert.equal(
    quotaView(s, { tenantId: TENANT_A, planSlug: null, currentPeriodEnd: PERIOD_END_SEC, minutenJeTarif: MINUTEN_JE_TARIF }),
    null,
  );
});

test("(9) kein Periodenanker (currentPeriodEnd null) -> fail-closed wie das Gate, Rest 0", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 9 });
  assert.deepEqual(quotaA(s, { currentPeriodEnd: null }), {
    includedMinutes: 30,
    usedMinutes: 0,
    remainingMinutes: 0,
    exhausted: true,
  });
});

test("(10) business -> includedMinutes 120", () => {
  const s = makeDefaultState();
  assert.equal(quotaA(s, { planSlug: "business" }).includedMinutes, 120);
});

test("(11) voiceMinutesUsedSince summiert ab sinceIso (Raw-Reader)", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 4, occurredAt: IN_WINDOW });
  seedVoice(s, { quantity: 6, occurredAt: OUT_OF_WINDOW });
  assert.equal(voiceMinutesUsedSince(s, TENANT_A, "2026-06-01T00:00:00.000Z"), 4);
});

test("(12) Anzeige ehrt persistierten currentPeriodStart (Fenster == Gate)", () => {
  const s = makeDefaultState();
  const START_SEC = Date.UTC(2026, 5, 20) / MS_PER_SECOND;
  seedVoice(s, { quantity: 7, occurredAt: "2026-06-17T10:00:00.000Z" });
  seedVoice(s, { quantity: 4, occurredAt: IN_WINDOW });
  const view = quotaView(s, {
    tenantId: TENANT_A,
    planSlug: "starter",
    currentPeriodStart: START_SEC,
    currentPeriodEnd: PERIOD_END_SEC,
    minutenJeTarif: MINUTEN_JE_TARIF,
  });
  assert.equal(view.usedMinutes, 4);
  const endIso = resolvePeriodStartIso({ currentPeriodEnd: PERIOD_END_SEC });
  assert.equal(voiceMinutesUsedSince(s, TENANT_A, endIso), 11);
});

test("(13) Rest und exhausted folgen derselben Rechnung wie die Sperre (restminuten)", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 30 });
  const withAnchor = quotaA(s);
  assert.equal(withAnchor.exhausted, true);
  assert.equal(
    withAnchor.remainingMinutes,
    restminuten({ kontingent: 30, gebuchteMinuten: 30, laufende: [], jetztMs: 0 }),
  );
  const noAnchor = quotaA(s, { currentPeriodEnd: null });
  assert.equal(noAnchor.exhausted, true);
  assert.equal(noAnchor.remainingMinutes, 0);
});

test("(14) includedMinutes kommt aus der Einstellung MINUTEN_STARTER, nicht aus dem Tarifkatalog", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 13 });
  assert.deepEqual(
    quotaA(s, { minutenJeTarif: { starter: 45, business: 120 } }),
    { includedMinutes: 45, usedMinutes: 13, remainingMinutes: 32, exhausted: false },
    "Einstellung starter=45: Kontingent 45, Rest 45 - 13",
  );
});

test("(15) includedMinutes des Tarifs business kommt aus der Einstellung MINUTEN_PRO", () => {
  const s = makeDefaultState();
  seedVoice(s, { quantity: 100 });
  assert.deepEqual(
    quotaA(s, { planSlug: "business", minutenJeTarif: { starter: 500, business: 100 } }),
    { includedMinutes: 100, usedMinutes: 100, remainingMinutes: 0, exhausted: true },
    "Einstellung business=100: Kontingent 100, 100 gebucht, erschoepft",
  );
});

test("(16) fehlt die Einstellung fuer den Tarif, ist das Kontingent 0 (fail-closed)", () => {
  const s = makeDefaultState();
  assert.deepEqual(
    quotaA(s, { minutenJeTarif: { starter: undefined, business: 120 } }),
    { includedMinutes: 0, usedMinutes: 0, remainingMinutes: 0, exhausted: true },
    "ohne Einstellung starter: Kontingent 0, gesperrt",
  );
});

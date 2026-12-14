import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as ausgehendeSperren from "../../src/telephony/outbound-gates.ts";
import { mitRoutenServer, postJson } from "../anrufe/routen-server.js";
import { localeFor, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { spendMonthEndDate } from "../../src/begriffe/abrechnung.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const { makeOutboundGates, E164_FORMAT_ERROR } = ausgehendeSperren;

function englischeSperrtexte() {
  assert.ok(ausgehendeSperren.SPERRTEXTE, "die englischen Sperrtexte stehen als SPERRTEXTE in outbound-gates.ts");
  return ausgehendeSperren.SPERRTEXTE;
}

const CONFIG_IDENTIFIER = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const ARG_PLACEHOLDER = "<arg>";

function materializeGateTexts(sperrtexte) {
  return Object.entries(sperrtexte).map(([key, value]) => ({
    label: key,
    text: typeof value === "function" ? value(...Array.from({ length: value.length }, () => ARG_PLACEHOLDER)) : value,
  }));
}

const VALID_TO = "+491711234567";
const DENIED_TO = "+870123456789";
const FOREIGN_TO = "+15551234567";
const HTTP_BAD_REQUEST = 400;

function defaultStore(overrides = {}) {
  return {
    countOutboundCallsSince: () => 0,
    kycReached: () => true,
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    budgetExceeded: () => false,
    tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 350, remainingCents: 650 }),
    tryReserveOutboundBudget: () => true,
    reserveExceedsBudget: () => false,
    withStoreLock: (fn) => fn(),
    claimPlatformSpendWarning: () => null,
    ...overrides,
  };
}

function makeDeps(o = {}) {
  return {
    store: mitSperreGelesen(defaultStore(o.store)),
    config: withConfigNamespaces({
      outboundFrozen: false,
      allowedCountryCodes: ["+49"],
      maxCallsPerHour: 100,
      perTargetWindowMs: 3600000,
      perTargetCallCap: 100,
      platformSpendCapCents: 800,
      ...o.config,
    }),
    requestTenant: () => "T",
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
  };
}

const gateBy = (gates, name) => gates.find((g) => g.name === name);

const PLAIN_PROFILE = Object.freeze({
  unrestricted: false,
  allowedCountryCodes: null,
  maxCallsPerHour: null,
  allowedNumbers: [],
});
const OPEN_PROFILE = Object.freeze({ ...PLAIN_PROFILE, unrestricted: true });

function baseCtx(overrides = {}) {
  return {
    req: {},
    to: VALID_TO,
    b: {},
    requestedBy: "owner",
    tenantId: "T",
    profile: OPEN_PROFILE,
    ...overrides,
  };
}

const CASES = [
  {
    label: "kyc",
    gate: "kyc",
    status: 403,
    grund: "kyc",
    deps: { store: { kycReached: () => false } },
    englisch: () => "Verification insufficient (KYC) for outbound calls. Please confirm your identity.",
  },
  {
    label: "abo",
    gate: "number_gate",
    status: 403,
    grund: "abo",
    deps: { store: { tenantInactive: () => true } },
    ctx: { profile: PLAIN_PROFILE },
    englisch: () => "Subscription inactive (account suspended). Outbound calls are blocked.",
  },
  {
    label: "billing_hold",
    gate: "number_gate",
    status: 403,
    grund: "billing_hold",
    deps: { store: { billingHoldActive: () => ({ reason: "payment_failed" }) } },
    ctx: { profile: PLAIN_PROFILE },
    englisch: () => "Outbound blocked: payment problem. Please check your payment method or contact the operator.",
  },
  {
    label: "allowlist",
    gate: "number_gate",
    status: 403,
    grund: "allowlist",
    deps: { store: { tenantActiveSubscriber: () => false } },
    ctx: { profile: PLAIN_PROFILE },
    englisch: () => "Outbound not authorised: no active subscription / no verification for this account.",
  },
  {
    label: "denylist",
    gate: "number_gate",
    status: 403,
    grund: "denylist",
    ctx: { to: DENIED_TO },
    englisch: () => `Number ${DENIED_TO} is blocked (emergency/premium/service number). Call refused.`,
  },
  {
    label: "land",
    gate: "number_gate",
    status: 403,
    grund: "land",
    ctx: { to: FOREIGN_TO },
    englisch: () => `Country code of ${FOREIGN_TO} is not allowed. Call refused.`,
  },
  {
    label: "stundenlimit",
    gate: "number_gate",
    status: 429,
    grund: "stundenlimit",
    deps: { config: { maxCallsPerHour: 5 }, store: { countOutboundCallsSince: () => 5 } },
    englisch: () => "Hourly limit for outbound calls reached. Please try again later.",
  },
  {
    label: "ziel_limit",
    gate: "number_gate",
    status: 429,
    grund: "ziel_limit",
    deps: {
      config: { perTargetCallCap: 2 },
      store: { countOutboundCallsSince: (_since, filter) => (filter?.to ? 2 : 0) },
    },
    englisch: () => "Repeat limit for this destination reached. Please try again later.",
  },
  {
    label: "budget_tenant (lesbarer Bucket)",
    gate: "budget",
    status: 402,
    grund: "budget_tenant",
    deps: { store: { budgetExceeded: () => true } },
    englisch: () => "Your budget limit is reached: 3.50 of 10.00 EUR used.",
  },
  {
    label: "budget_tenant (D7, unbuchbarer Bucket)",
    gate: "budget",
    status: 402,
    grund: "budget_tenant",
    deps: {
      store: {
        budgetExceeded: () => true,
        tenantBudgetSnapshot: () => ({ capCents: 800, spentCents: null, remainingCents: null }),
      },
    },
    englisch: () => "Your budget is locked: the usage total is unreadable. Please contact the operator.",
  },
  {
    label: "reserve_ueber_rest",
    gate: "reserve_budget",
    status: 402,
    grund: "reserve_ueber_rest",
    deps: {
      store: {
        tryReserveOutboundBudget: () => false,
        reserveExceedsBudget: () => true,
        tenantBudgetSnapshot: () => ({ capCents: 800, spentCents: 779, remainingCents: 21 }),
      },
    },
    ctx: { reserveCents: 60 },
    englisch: () =>
      `This call no longer fits your budget: 0.39 EUR short. The current spend month ends on ${spendMonthEndDate(Date.now())}.`,
  },
  {
    label: "reserve_erschoepft",
    gate: "reserve_budget",
    status: 402,
    grund: "reserve_erschoepft",
    deps: {
      store: {
        tryReserveOutboundBudget: () => false,
        reserveExceedsBudget: () => true,
        tenantBudgetSnapshot: () => ({ capCents: 800, spentCents: 800, remainingCents: 0 }),
      },
    },
    ctx: { reserveCents: 60 },
    englisch: () =>
      `Your budget is exhausted: 0.60 EUR short. The current spend month ends on ${spendMonthEndDate(Date.now())}.`,
  },
];

async function denialFor(testCase, language) {
  const { gates } = makeOutboundGates(makeDeps(testCase.deps));
  return gateBy(gates, testCase.gate).run(baseCtx({ ...testCase.ctx, language }));
}

for (const testCase of CASES) {
  test(`Gate-Ablehnung ${testCase.label}: Text ist in jeder Startsprache englisch, grund/status bleiben sprachfrei`, async () => {
    const englisch = testCase.englisch();
    for (const language of SUPPORTED_LANGUAGES) {
      const denial = await denialFor(testCase, language);
      assert.equal(denial.status, testCase.status, `${language}: Status ist Protokoll`);
      assert.equal(denial.audit.grund, testCase.grund, `${language}: grund ist Protokoll`);
      assert.match(
        denial.audit.detail,
        new RegExp(`grund=${testCase.grund}`),
        `${language}: die Forensik-Zeile traegt denselben Grund`,
      );
      assert.equal(denial.body.error, englisch, `${language}: der Anzeigetext ist der englische Sperrtext`);
    }
  });
}

test("budgetUnreadable traegt keine Ziffer", () => {
  assert.ok(!/\d/.test(englischeSperrtexte().budgetUnreadable), "budgetUnreadable ziffernfrei");
});

test("Formatfehler (400): sprach-unabhaengiger E164_FORMAT_ERROR, kein Audit", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const { gates } = makeOutboundGates(makeDeps());
    const formatDenial = await gateBy(gates, "number_gate").run(baseCtx({ to: "keine-nummer", language }));
    assert.equal(formatDenial.status, 400);
    assert.equal(formatDenial.audit, null);
    assert.equal(formatDenial.body.error, E164_FORMAT_ERROR);
    const trunkDenial = await gateBy(gates, "trunk_zero_normalized").run(
      baseCtx({ to: "+4901737123456", language }),
    );
    assert.equal(trunkDenial.status, 400);
    assert.equal(trunkDenial.audit, null);
    assert.equal(trunkDenial.body.error, E164_FORMAT_ERROR);
  }
});

test("P15b/C1: der E.164-Formattext ist englisch und liegt nicht in den Sperrtexten", () => {
  assert.match(E164_FORMAT_ERROR, /must be E\.164/);
  const values = Object.values(englischeSperrtexte()).map((v) =>
    typeof v === "function" ? v(...Array.from({ length: v.length }, () => "<arg>")) : v,
  );
  assert.ok(!values.includes(E164_FORMAT_ERROR), "der Formatfehler gehoert NICHT in SPERRTEXTE");
});

test("Kein Locale-Buendel fuehrt noch Sperrtexte (gates) oder MCP-Texte (mcp)", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    assert.equal(Object.hasOwn(localeFor(language), "gates"), false, `${language}: LOCALES.${language}.gates gibt es nicht mehr`);
    assert.equal(Object.hasOwn(localeFor(language), "mcp"), false, `${language}: LOCALES.${language}.mcp gibt es nicht mehr`);
  }
});

test("P15b/C1: die Anruf-Route lehnt eine Nummer mit Fernvorwahl-Null vor allen Gates mit dem E.164-Formattext ab", async () => {
  const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
  const gelaufeneGates = [];
  const router = makeCallRoutes({
    ...vorspannDiAttrappe(),
    store: {},
    config: { voice: { elevenLabsOutbound: { enabled: false } } },
    audit: () => {},
    outboundGates: [
      {
        name: "mitschreibendes-gate",
        run: () => {
          gelaufeneGates.push("mitschreibendes-gate");
          return null;
        },
      },
    ],
    tenant: { requestTenant: () => null, requireTenant: () => null, tenantOwnsCall: () => false },
    arm: {},
  });
  const antwort = await mitRoutenServer(router, async (basis) => {
    const gesendet = await postJson(`${basis}/api/calls`, { to: "+4901737123456", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") });
    return { status: gesendet.status, inhalt: await gesendet.json() };
  });
  assert.equal(antwort.status, HTTP_BAD_REQUEST);
  assert.deepEqual(antwort.inhalt, { error: E164_FORMAT_ERROR });
  assert.deepEqual(gelaufeneGates, []);
});

test("P15b/C3: kein Ablehnungstext nennt einen internen Konfigurations-Bezeichner", () => {
  const sperrtexte = englischeSperrtexte();
  const texts = materializeGateTexts(sperrtexte);
  assert.equal(texts.length, Object.keys(sperrtexte).length, "jeder Schluessel wurde geprueft");
  assert.ok(texts.length > 0);
  const hits = texts.filter((t) => CONFIG_IDENTIFIER.test(t.text));
  assert.deepEqual(
    hits.map((h) => `${h.label}: ${h.text.match(CONFIG_IDENTIFIER)[0]}`),
    [],
    "ein Ablehnungstext nennt NIE einen internen Env-/Konfigurationsnamen",
  );
});

test("P15b/C3: das Waechter-Muster trifft legitime Kuerzel NICHT (Kalibrierung)", () => {
  for (const ok of ["KYC", "SMS", "EUR", "E.164", "NaN", "Hermes", "Anruf verweigert."])
    assert.equal(CONFIG_IDENTIFIER.test(ok), false, `${ok} ist kein Konfigurations-Bezeichner`);
  for (const bad of ["ALLOWED_COUNTRY_CODES", "MAX_BUDGET_EUR", "OUTBOUND_FROZEN"])
    assert.equal(CONFIG_IDENTIFIER.test(bad), true, `${bad} muss anschlagen`);
});

test("Sperrtexte stehen nur an einem Ort: src/i18n/gate-texts.ts gibt es nicht mehr", () => {
  assert.equal(
    existsSync(new URL("../../src/i18n/gate-texts.ts", import.meta.url)),
    false,
    "die Gate-Tabelle mit de/en/fr ist geloescht, die englischen Texte stehen in SPERRTEXTE",
  );
});

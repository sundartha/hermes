import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as ausgehendeSperren from "../../src/anrufe/eingang.ts";
import { localeFor, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";

const { makeOutboundGates } = ausgehendeSperren;
const E164_KENNUNG = "invalid_e164";

const CONFIG_IDENTIFIER = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const KENNUNG = /^[a-z0-9_]+$/;

const VALID_TO = "+491711234567";
const DENIED_TO = "+870123456789";
const FOREIGN_TO = "+15551234567";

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
    koerper: {},
    requestedBy: "owner",
    tenantId: "T",
    kunde: { ownerName: "Alice", country: "DE", privateNumber: null, profile: OPEN_PROFILE },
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
  },
  {
    label: "abo",
    gate: "number_gate",
    status: 403,
    grund: "abo",
    deps: { store: { tenantInactive: () => true } },
    ctx: { profile: PLAIN_PROFILE },
  },
  {
    label: "allowlist",
    gate: "number_gate",
    status: 403,
    grund: "allowlist",
    deps: { store: { tenantActiveSubscriber: () => false } },
    ctx: { profile: PLAIN_PROFILE },
  },
  {
    label: "denylist",
    gate: "number_gate",
    status: 403,
    grund: "denylist",
    ctx: { to: DENIED_TO },
  },
  {
    label: "land",
    gate: "number_gate",
    status: 403,
    grund: "land",
    ctx: { to: FOREIGN_TO },
  },
  {
    label: "stundenlimit",
    gate: "number_gate",
    status: 429,
    grund: "stundenlimit",
    deps: { config: { maxCallsPerHour: 5 }, store: { countOutboundCallsSince: () => 5 } },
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
  },
];

async function denialFor(testCase, language) {
  const { gates } = makeOutboundGates(makeDeps(testCase.deps));
  return gateBy(gates, testCase.gate).run(baseCtx({ ...testCase.ctx, language }));
}

for (const testCase of CASES) {
  test(`Gate-Ablehnung ${testCase.label}: error ist in jeder Startsprache die Kennung, grund/status bleiben sprachfrei`, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const denial = await denialFor(testCase, language);
      assert.equal(denial.status, testCase.status, `${language}: Status ist Protokoll`);
      assert.equal(denial.audit.grund, testCase.grund, `${language}: grund ist Protokoll`);
      assert.match(
        denial.audit.detail,
        new RegExp(`grund=${testCase.grund}`),
        `${language}: die Forensik-Zeile traegt denselben Grund`,
      );
      assert.equal(denial.body.error, testCase.grund, `${language}: error ist die Kennung des Sperrgrunds, kein Satz`);
    }
  });
}

test("Formatfehler (400): sprach-unabhaengige Kennung invalid_e164, das Protokoll nennt grund=format", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const { gates } = makeOutboundGates(makeDeps());
    const formatDenial = await gateBy(gates, "number_gate").run(baseCtx({ to: "keine-nummer", language }));
    assert.equal(formatDenial.status, 400);
    assert.equal(formatDenial.audit?.grund, "format", `${language}: der Grund im Protokoll ist sprachfrei`);
    assert.equal(formatDenial.body.error, E164_KENNUNG, `${language}: die Formatablehnung trägt die Kennung invalid_e164`);
  }
});

test("Kein Locale-Buendel fuehrt noch Sperrtexte (gates) oder MCP-Texte (mcp)", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    assert.equal(Object.hasOwn(localeFor(language), "gates"), false, `${language}: LOCALES.${language}.gates gibt es nicht mehr`);
    assert.equal(Object.hasOwn(localeFor(language), "mcp"), false, `${language}: LOCALES.${language}.mcp gibt es nicht mehr`);
  }
});

test("P15b/C3: kein Ablehnungstext nennt einen internen Konfigurations-Bezeichner", async () => {
  const fehler = [];
  for (const testCase of CASES) fehler.push({ label: testCase.label, text: (await denialFor(testCase, "de")).body.error });
  assert.equal(fehler.length, CASES.length, "jede Ablehnung wurde geprueft");
  const hits = fehler.filter((f) => CONFIG_IDENTIFIER.test(f.text) || !KENNUNG.test(f.text));
  assert.deepEqual(
    hits.map((h) => `${h.label}: ${h.text}`),
    [],
    "ein Ablehnungstext ist eine Kennung und nennt NIE einen internen Env-/Konfigurationsnamen",
  );
});

test("P15b/C3: das Waechter-Muster trifft legitime Kuerzel NICHT (Kalibrierung)", () => {
  for (const ok of ["KYC", "SMS", "EUR", "E.164", "NaN", "Hermes", "Anruf verweigert."])
    assert.equal(CONFIG_IDENTIFIER.test(ok), false, `${ok} ist kein Konfigurations-Bezeichner`);
  for (const bad of ["ALLOWED_COUNTRY_CODES", "MAX_BUDGET_EUR", "OUTBOUND_FROZEN"])
    assert.equal(CONFIG_IDENTIFIER.test(bad), true, `${bad} muss anschlagen`);
});

test("Sperrtexte gibt es nicht mehr: weder src/i18n/gate-texts.ts noch SPERRTEXTE am Eingang des Anrufbereichs", () => {
  assert.equal(
    existsSync(new URL("../../src/i18n/gate-texts.ts", import.meta.url)),
    false,
    "die Gate-Tabelle mit de/en/fr ist geloescht",
  );
  assert.equal(
    Object.hasOwn(ausgehendeSperren, "SPERRTEXTE"),
    false,
    "jede Sperre setzt error aus ihrem Grund, eine Tabelle mit Sperrtexten gibt es nicht mehr",
  );
});

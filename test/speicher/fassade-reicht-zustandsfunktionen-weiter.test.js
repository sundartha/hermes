import assert from "node:assert/strict";
import { test } from "node:test";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import * as fassade from "../../src/store.js";
import * as zustandsfunktionen from "../../src/store/state-ops.js";
import { ROOT } from "../helpers.js";

const DOPPELTE_NAMEN = [
  "markNumberElInboundTrunkBelegt",
  "newId",
  "pendingConsult",
  "planMinutesExceeded",
  "setTenantGeo",
  "tenantActiveSubscriber",
  "tenantGeo",
  "tenantInactive",
  "tenantStripe",
  "tenantSubscription",
];

const NAMEN_UNTER_EIGENEM_NAMEN = [
  "RELEASE_VERDICT",
  "activateNumber",
  "aiCostCents",
  "attachNumberPaymentIntent",
  "attachNumberRegistration",
  "beginCapturing",
  "beginProvisioning",
  "callLookups",
  "chargeAnchorsOfCall",
  "chargeAnchorsOfUsage",
  "classifyNumbersForRelease",
  "classifyQueuedProvisioningJobs",
  "consultAnswerAwaitingDelivery",
  "consultQuotaUsed",
  "convertProviderMicroToBucketCents",
  "elevenLabsLookupCount",
  "failNumber",
  "failedNumberCount",
  "findNumber",
  "hasPrunedSomething",
  "inputTokensOf",
  "isConsultEventId",
  "klingelRueckfrageWartbar",
  "markNumberGekauft",
  "markProvisioningJob",
  "nextCostTruingAttempt",
  "normalizePrivateNumber",
  "numberBusyReason",
  "numberReleaseVerdict",
  "numbersDueForMonthMeter",
  "openOutageAlert",
  "openPlatformBindingByPurpose",
  "recordProvisioningJob",
  "redriveAgeHoldReason",
  "registerTenant",
  "releaseNumber",
  "requestNumber",
  "syncPlatformBindings",
  "tenantHasLiveNumber",
  "tenantNumbersForErase",
  "tenantsOf",
  "tokenCostMicroCents",
  "ttsQuotaExhausted",
  "unbindOwnPlatformBindings",
  "voiceMinutesUsedSince",
  "zustellbareKlingelAntwort",
];

const BISHER_WEITERGEREICHT = ["classifyCallTime", "SUBSCRIPTION_PATCH_FIELDS"];
const NUR_IM_SPEICHER_GEBRAUCHT = [
  "applyOwnerIdentity",
  "canTransitionNumber",
  "claimOutageAlert",
  "actionItemKey",
];
const PAUSCHALE_WEITERREICHUNG = "ExportAllDeclaration[source.value=/(^|\\/)state-ops(\\.js)?$/]";
const MANDANT = "t1";
const ANDERER_MANDANT = "t2";
const UNBEKANNTER_MANDANT = "t_unbekannt";

test("fassade-reicht-zustandsfunktionen-weiter: jeder außerhalb des Speichers gebrauchte Name ist an der Fassade dieselbe Funktion wie in state-ops.js", () => {
  const abweichend = NAMEN_UNTER_EIGENEM_NAMEN.filter(
    (name) => zustandsfunktionen[name] === undefined || fassade[name] !== zustandsfunktionen[name],
  );
  assert.deepEqual(
    abweichend,
    [],
    "erwartet: src/store.js reicht diese Namen aus state-ops.js unter ihrem Namen weiter, ohne Nachbau und ohne Hülle",
  );
});

test("fassade-reicht-zustandsfunktionen-weiter: die bisherigen Weiterreichungen bleiben dieselben", () => {
  for (const name of BISHER_WEITERGEREICHT) {
    assert.notEqual(fassade[name], undefined, `src/store.js liefert ${name}`);
    assert.equal(
      fassade[name],
      zustandsfunktionen[name],
      `store.${name} bleibt die Weiterreichung aus state-ops.js`,
    );
  }
});

for (const name of DOPPELTE_NAMEN) {
  test(`fassade-reicht-zustandsfunktionen-weiter: ${name}ImZustand ist die reine Funktion, ${name} bleibt der Backend-Aufruf`, () => {
    assert.equal(typeof zustandsfunktionen[name], "function", `state-ops.js liefert ${name}`);
    assert.equal(
      fassade[`${name}ImZustand`],
      zustandsfunktionen[name],
      `erwartet: store.${name}ImZustand ist dieselbe Funktion wie ${name} aus state-ops.js`,
    );
    assert.equal(typeof fassade[name], "function", `erwartet: store.${name} bleibt vorhanden`);
    assert.notEqual(
      fassade[name],
      zustandsfunktionen[name],
      `erwartet: store.${name} bleibt der Backend-Aufruf, nicht die Zustandsfunktion`,
    );
  });
}

test("fassade-reicht-zustandsfunktionen-weiter: tenantGeoImZustand liest das Land des Mandanten aus dem Zustand", () => {
  const { tenantGeoImZustand } = fassade;
  assert.equal(
    typeof tenantGeoImZustand,
    "function",
    "erwartet: src/store.js liefert tenantGeoImZustand",
  );
  const zustand = { tenants: [{ id: MANDANT, country: "DE", status: "active" }] };
  assert.deepEqual(tenantGeoImZustand(zustand, MANDANT), { country: "DE" });
  assert.deepEqual(tenantGeoImZustand(zustand, UNBEKANNTER_MANDANT), { country: null });
});

test("fassade-reicht-zustandsfunktionen-weiter: tenantInactiveImZustand ist nur für einen nicht aktiven Mandanten wahr", () => {
  const { tenantInactiveImZustand } = fassade;
  assert.equal(
    typeof tenantInactiveImZustand,
    "function",
    "erwartet: src/store.js liefert tenantInactiveImZustand",
  );
  const zustand = {
    tenants: [
      { id: MANDANT, status: "suspended" },
      { id: ANDERER_MANDANT, status: "active" },
    ],
  };
  assert.equal(tenantInactiveImZustand(zustand, MANDANT), true);
  assert.equal(tenantInactiveImZustand(zustand, ANDERER_MANDANT), false);
  assert.equal(tenantInactiveImZustand(zustand, UNBEKANNTER_MANDANT), false);
});

test("fassade-reicht-zustandsfunktionen-weiter: was außerhalb des Speichers niemand braucht, reicht die Fassade nicht durch", () => {
  for (const name of NUR_IM_SPEICHER_GEBRAUCHT) {
    assert.equal(typeof zustandsfunktionen[name], "function", `state-ops.js liefert ${name}`);
    assert.equal(
      fassade[name],
      undefined,
      `erwartet: src/store.js reicht ${name} nicht pauschal aus state-ops.js durch`,
    );
  }
});

test("fassade-reicht-zustandsfunktionen-weiter: src/store.js hat kein export * aus state-ops.js", async () => {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js"],
        languageOptions: { parser: tseslint.parser, sourceType: "module" },
        rules: { "no-restricted-syntax": ["error", PAUSCHALE_WEITERREICHUNG] },
      },
    ],
  });
  const [ergebnis] = await eslint.lintFiles(["src/store.js"]);
  assert.deepEqual(
    ergebnis.messages.filter((meldung) => meldung.fatal),
    [],
    "src/store.js ließ sich nicht lesen",
  );
  assert.deepEqual(
    ergebnis.messages.map((meldung) => `Zeile ${meldung.line}`),
    [],
    "erwartet: die Fassade nennt jeden weitergereichten Namen einzeln, kein export * aus state-ops.js",
  );
});

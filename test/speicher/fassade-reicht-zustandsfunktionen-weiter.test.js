import assert from "node:assert/strict";
import { test } from "node:test";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import * as fassade from "../../src/store.js";
import { ROOT } from "../helpers.js";

const NUR_IM_ZUSTAND = ["markNumberElInboundTrunkBelegt"];
const DOPPELTE_NAMEN = [
  "newId",
  "pendingConsult",
  "setTenantGeo",
  "tenantActiveSubscriber",
  "tenantGeo",
  "tenantInactive",
  "tenantStripe",
  "tenantSubscription",
];

const NAMEN_UNTER_EIGENEM_NAMEN = [
  "activateNumber",
  "aiCostCents",
  "attachNumberRegistration",
  "callLookups",
  "classifyQueuedProvisioningJobs",
  "consultAnswerAwaitingDelivery",
  "consultQuotaUsed",
  "convertProviderMicroToBucketCents",
  "elevenLabsLookupCount",
  "failNumber",
  "findNumber",
  "hasPrunedSomething",
  "inputTokensOf",
  "isConsultEventId",
  "klingelRueckfrageWartbar",
  "markProvisioningJob",
  "normalizePrivateNumber",
  "numberBusyReason",
  "numbersDueForMonthMeter",
  "openPlatformBindingByPurpose",
  "recordProvisioningJob",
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
  "actionItemKey",
  "failedNumberCount",
  "redriveAgeHoldReason",
];
const PAUSCHALE_WEITERREICHUNG = "ExportAllDeclaration[source.value=/(^|\\/)state-ops(\\.js)?$/]";
const MANDANT = "t1";
const ANDERER_MANDANT = "t2";
const UNBEKANNTER_MANDANT = "t_unbekannt";

const WEITERREICHUNG_AUS_STATE_OPS =
  "ExportNamedDeclaration[source.value=/(^|\\/)state-ops(\\.js)?$/] > ExportSpecifier";
const ALLE_NAMEN = [
  ...NAMEN_UNTER_EIGENEM_NAMEN,
  ...BISHER_WEITERGEREICHT,
  ...NUR_IM_SPEICHER_GEBRAUCHT,
  ...NUR_IM_ZUSTAND,
  ...DOPPELTE_NAMEN,
];
const PAARE = [
  ...[...NAMEN_UNTER_EIGENEM_NAMEN, ...BISHER_WEITERGEREICHT].map((name) => [name, name]),
  ...[...NUR_IM_ZUSTAND, ...DOPPELTE_NAMEN].map((name) => [`${name}ImZustand`, name]),
];

async function weiterreichungenAusStateOps() {
  const suchen = [
    ...ALLE_NAMEN.map((name) => ({
      selector: `${WEITERREICHUNG_AUS_STATE_OPS}[exported.name="${name}"]`,
      message: `name:${name}`,
    })),
    ...PAARE.map(([exportiert, lokal]) => ({
      selector: `${WEITERREICHUNG_AUS_STATE_OPS}[exported.name="${exportiert}"][local.name="${lokal}"]`,
      message: `paar:${exportiert}<-${lokal}`,
    })),
  ];
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js"],
        languageOptions: { parser: tseslint.parser, sourceType: "module" },
        rules: { "no-restricted-syntax": ["error", ...suchen] },
      },
    ],
  });
  const [ergebnis] = await eslint.lintFiles(["src/store.js"]);
  assert.deepEqual(
    ergebnis.messages.filter((meldung) => meldung.fatal),
    [],
    "src/store.js ließ sich nicht lesen",
  );
  const treffer = new Set(ergebnis.messages.map((meldung) => meldung.message));
  return {
    reichtWeiter: (exportiert, lokal) => treffer.has(`paar:${exportiert}<-${lokal}`),
    has: (exportiert) => treffer.has(`name:${exportiert}`),
  };
}

const weitergereicht = await weiterreichungenAusStateOps();

test("fassade-reicht-zustandsfunktionen-weiter: jeder außerhalb des Speichers gebrauchte Name ist an der Fassade dieselbe Funktion wie in state-ops.js", () => {
  const abweichend = NAMEN_UNTER_EIGENEM_NAMEN.filter(
    (name) => !weitergereicht.reichtWeiter(name, name) || fassade[name] === undefined,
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
      weitergereicht.reichtWeiter(name, name),
      true,
      `store.${name} bleibt die Weiterreichung aus state-ops.js`,
    );
  }
});

test("fassade-reicht-zustandsfunktionen-weiter: den Trunk-Beleg gibt es an der Fassade nur noch als reine Zustandsfunktion", () => {
  for (const name of NUR_IM_ZUSTAND) {
    assert.equal(weitergereicht.reichtWeiter(`${name}ImZustand`, name), true, `store.${name}ImZustand ist die Funktion aus state-ops.js`);
    assert.equal(fassade[name], undefined, `erwartet: src/store.js liefert kein ${name} mehr, das über die Kopie schreibt`);
  }
});

for (const name of DOPPELTE_NAMEN) {
  test(`fassade-reicht-zustandsfunktionen-weiter: ${name}ImZustand ist die reine Funktion, ${name} bleibt der Backend-Aufruf`, () => {
    assert.equal(
      weitergereicht.reichtWeiter(`${name}ImZustand`, name),
      true,
      `erwartet: store.${name}ImZustand ist dieselbe Funktion wie ${name} aus state-ops.js`,
    );
    assert.equal(
      typeof fassade[`${name}ImZustand`],
      "function",
      `erwartet: src/store.js liefert ${name}ImZustand`,
    );
    assert.equal(typeof fassade[name], "function", `erwartet: store.${name} bleibt vorhanden`);
    assert.equal(
      weitergereicht.has(name),
      false,
      `erwartet: store.${name} bleibt der Backend-Aufruf, nicht die Zustandsfunktion`,
    );
    assert.notEqual(
      fassade[name],
      fassade[`${name}ImZustand`],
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
    assert.equal(
      weitergereicht.has(name),
      false,
      `erwartet: src/store.js reicht ${name} nicht aus state-ops.js weiter`,
    );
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

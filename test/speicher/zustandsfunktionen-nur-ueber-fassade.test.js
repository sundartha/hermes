import assert from "node:assert/strict";
import { relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import * as eingang from "../../src/store.js";
import { TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const FASSADE = "(^|/)store\\.js$";
const ZUSTANDSFUNKTIONEN = "(^|/)state-ops(\\.js)?$";
const AUSSERHALB_DES_SPEICHERS = {
  files: ["src/**/*.{js,mjs,cjs,ts}"],
  ignores: ["src/store/**", "src/store.js"],
};

const GLEICHE_NAMEN = [
  "FROM_SOURCE",
  "RELEASE_VERDICT",
  "activateNumber",
  "aiCostCents",
  "attachNumberPaymentIntent",
  "attachNumberRegistration",
  "beginCapturing",
  "beginProvisioning",
  "callLookups",
  "callStartAnchorMs",
  "cappedEndedAtMs",
  "carrierEndMsOf",
  "chargeAnchorsOfCall",
  "chargeAnchorsOfUsage",
  "classifyCallTime",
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
  "istKlingelRueckfrage",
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
  "openingLineHash",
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

const NUR_IM_SPEICHER = ["makeDefaultState", "inboxEntryView"];

const imZustand = (name) => `${name}ImZustand`;

const BISHERIGE_NUTZER_DOPPELTER_NAMEN = {
  "src/billing/meter.js": ["planMinutesExceeded"],
  "src/billing/provision-retry-sweep.ts": ["tenantStripe"],
  "src/billing/provision-retry.ts": ["tenantActiveSubscriber", "tenantStripe"],
  "src/billing/provision-trigger.ts": ["tenantGeo"],
  "src/boot.js": ["pendingConsult"],
  "src/onboarding.ts": ["markNumberElInboundTrunkBelegt", "tenantStripe", "tenantSubscription"],
  "src/release-reconcile.ts": ["tenantInactive"],
  "src/routes/api-calls.ts": ["newId"],
  "src/routes/api-onboard.js": ["setTenantGeo"],
  "src/self-service-routes.js": ["tenantGeo"],
};

async function meldungenFuer(dateien, regeln) {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      { ...AUSSERHALB_DES_SPEICHERS, rules: regeln },
      { files: ["src/store.js"], rules: regeln },
    ],
  });
  const ergebnisse = await eslint.lintFiles(dateien);
  const fatal = ergebnisse.flatMap((ergebnis) =>
    ergebnis.messages.filter((meldung) => meldung.fatal),
  );
  assert.deepEqual(fatal, [], "jede Datei lässt sich lesen");
  return ergebnisse.flatMap((ergebnis) =>
    ergebnis.messages.map((meldung) => ({
      datei: relative(WURZEL, ergebnis.filePath),
      text: meldung.message,
    })),
  );
}

const importierterName = (text) => /^'([\w$]+)' import from/.exec(text)?.[1];

async function benannteImporteAusFassade(dateien, namen) {
  const regeln = {
    "no-restricted-imports": ["error", { patterns: [{ regex: FASSADE, importNames: namen }] }],
  };
  const meldungen = await meldungenFuer(dateien, regeln);
  return meldungen
    .map(({ datei, text }) => ({ datei, name: importierterName(text) }))
    .filter(({ name }) => name !== undefined)
    .map(({ datei, name }) => `${datei}: ${name}`);
}

test("zustandsfunktionen-nur-ueber-fassade: keine Datei unter src/ außerhalb des Speichers importiert state-ops.js direkt", async () => {
  const regeln = {
    "no-restricted-imports": ["error", { patterns: [{ regex: ZUSTANDSFUNKTIONEN }] }],
    "no-restricted-syntax": [
      "error",
      { selector: "ImportExpression[source.value=/state-ops/]", message: "dynamischer Import" },
    ],
  };
  const meldungen = await meldungenFuer(AUSSERHALB_DES_SPEICHERS.files, regeln);
  const direkt = meldungen
    .filter(({ datei }) => datei !== "src/store.js")
    .map(({ datei }) => datei);
  assert.deepEqual(
    direkt,
    [],
    "nur src/store.js und src/store/ greifen auf state-ops.js zu, alle anderen über src/store.js",
  );
});

test("zustandsfunktionen-nur-ueber-fassade: state-ops.js ist kein Eingang des Bausteins speicher mehr, die übrigen Eingänge bleiben", () => {
  const speicher = echteKarte().bausteine.find((eintrag) => eintrag.baustein === "speicher");
  assert.deepEqual(
    [...speicher.eingaenge].sort(),
    [
      "src/audit-store.js",
      "src/store.js",
      "src/store/cost-evidence.ts",
      "src/store/portal.js",
      "src/store/views.ts",
    ],
    "speicher hat nur noch die Fassade und die übrigen Eingänge, nicht src/store/state-ops.js",
  );
});

test("zustandsfunktionen-nur-ueber-fassade: store.js reicht state-ops.js nicht pauschal durch", async () => {
  const regeln = {
    "no-restricted-syntax": [
      "error",
      {
        selector: "ExportAllDeclaration[source.value=/state-ops/]",
        message: "pauschale Weiterreichung",
      },
    ],
  };
  assert.deepEqual(
    await meldungenFuer(["src/store.js"], regeln),
    [],
    "kein export * aus state-ops.js",
  );
  for (const name of NUR_IM_SPEICHER)
    assert.equal(name in eingang, false, `${name} bleibt innerhalb des Speichers`);
});

test("zustandsfunktionen-nur-ueber-fassade: store.js stellt die 53 gleichnamigen Funktionen und Werte aus state-ops.js bereit", () => {
  const fehlend = GLEICHE_NAMEN.filter((name) => eingang[name] === undefined);
  assert.deepEqual(
    fehlend,
    [],
    "jeder Name, den Dateien außerhalb des Speichers brauchen, kommt aus src/store.js",
  );
  assert.equal(
    eingang.SUBSCRIPTION_PATCH_FIELDS?.planSlug,
    "stripePlanSlug",
    "SUBSCRIPTION_PATCH_FIELDS bleibt weitergereicht",
  );
});

test("zustandsfunktionen-nur-ueber-fassade: die 10 doppelten Namen gibt es als …ImZustand, die Backend-Aufrufe behalten ihren Namen", () => {
  const fehlend = DOPPELTE_NAMEN.filter((name) => typeof eingang[imZustand(name)] !== "function");
  assert.deepEqual(
    fehlend,
    [],
    "jede reine Zustandsfunktion ist als <name>ImZustand über src/store.js erreichbar",
  );
  for (const name of DOPPELTE_NAMEN) {
    assert.equal(
      typeof eingang[name],
      "function",
      `${name} bleibt als Export von store.js vorhanden`,
    );
    assert.notEqual(
      eingang[name],
      eingang[imZustand(name)],
      `${name} bleibt der Backend-Aufruf, nicht die Zustandsfunktion`,
    );
  }
});

test("zustandsfunktionen-nur-ueber-fassade: tenantGeoImZustand liest das Land eines Tenants aus dem Zustand", () => {
  const zustand = { tenants: [{ id: "t1", country: "DE", status: TENANT_STATUS.ACTIVE }] };
  assert.equal(
    typeof eingang.tenantGeoImZustand,
    "function",
    "store.js stellt tenantGeoImZustand bereit",
  );
  assert.deepEqual(eingang.tenantGeoImZustand(zustand, "t1"), { country: "DE" });
});

test("zustandsfunktionen-nur-ueber-fassade: tenantInactiveImZustand ist für einen gesperrten Tenant wahr und für einen aktiven falsch", () => {
  const zustand = {
    tenants: [
      { id: "gesperrt", status: TENANT_STATUS.SUSPENDED },
      { id: "aktiv", status: TENANT_STATUS.ACTIVE },
    ],
  };
  assert.equal(
    typeof eingang.tenantInactiveImZustand,
    "function",
    "store.js stellt tenantInactiveImZustand bereit",
  );
  assert.equal(eingang.tenantInactiveImZustand(zustand, "gesperrt"), true);
  assert.equal(eingang.tenantInactiveImZustand(zustand, "aktiv"), false);
});

test("zustandsfunktionen-nur-ueber-fassade: niemand außerhalb des Speichers importiert einen doppelten Namen ohne ImZustand benannt aus store.js", async () => {
  const verwechselt = await benannteImporteAusFassade(
    AUSSERHALB_DES_SPEICHERS.files,
    DOPPELTE_NAMEN,
  );
  const ausserhalb = verwechselt.filter((eintrag) => !eintrag.startsWith("src/store.js:"));
  assert.deepEqual(
    ausserhalb,
    [],
    "die reine Zustandsfunktion heißt in store.js <name>ImZustand, der Name ohne Endung ist der Backend-Aufruf",
  );
});

test("zustandsfunktionen-nur-ueber-fassade: die bisherigen Nutzer holen die doppelten Namen als …ImZustand aus store.js", async () => {
  const erwartet = Object.entries(BISHERIGE_NUTZER_DOPPELTER_NAMEN).flatMap(([datei, namen]) =>
    namen.map((name) => `${datei}: ${imZustand(name)}`),
  );
  const gefunden = await benannteImporteAusFassade(
    Object.keys(BISHERIGE_NUTZER_DOPPELTER_NAMEN),
    DOPPELTE_NAMEN.map(imZustand),
  );
  const fehlend = erwartet.filter((eintrag) => !gefunden.includes(eintrag));
  assert.deepEqual(
    fehlend,
    [],
    "jede dieser Dateien importiert die reine Zustandsfunktion als <name>ImZustand aus src/store.js",
  );
});

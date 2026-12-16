import assert from "node:assert/strict";
import { test } from "node:test";

import * as fassade from "../../src/store.js";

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
  "classifyCallTime",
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

const MANDANT = "t1";

function ausDerFassade(name) {
  const wert = fassade[name];
  assert.notEqual(wert, undefined, `erwartet: src/store.js liefert ${name}, damit niemand den Speicher an der Fassade vorbei benutzt`);
  return wert;
}

test("fassade-reicht-zustandsfunktionen-weiter: jeder außerhalb des Speichers gebrauchte Name kommt aus der Fassade", () => {
  const fehlend = NAMEN_UNTER_EIGENEM_NAMEN.filter((name) => fassade[name] === undefined);
  assert.deepEqual(fehlend, [], "erwartet: src/store.js liefert alle Namen, die heute an der Fassade vorbei aus state-ops.js kommen");
  assert.notEqual(fassade.SUBSCRIPTION_PATCH_FIELDS, undefined);
});

for (const name of DOPPELTE_NAMEN) {
  test(`fassade-reicht-zustandsfunktionen-weiter: ${name}ImZustand ist die reine Funktion, ${name} bleibt der Backend-Aufruf`, () => {
    const imZustand = ausDerFassade(`${name}ImZustand`);
    assert.equal(typeof imZustand, "function");
    assert.equal(typeof fassade[name], "function", `erwartet: store.${name} bleibt vorhanden`);
    assert.notEqual(imZustand, fassade[name], `erwartet: store.${name} bleibt der Backend-Aufruf, nicht die Zustandsfunktion`);
  });
}

test("fassade-reicht-zustandsfunktionen-weiter: tenantGeoImZustand liest das Land des Mandanten aus dem Zustand", () => {
  const tenantGeoImZustand = ausDerFassade("tenantGeoImZustand");
  const zustand = { tenants: [{ id: MANDANT, country: "DE", status: "active" }] };
  assert.deepEqual(tenantGeoImZustand(zustand, MANDANT), { country: "DE" });
  assert.deepEqual(tenantGeoImZustand(zustand, "t_unbekannt"), { country: null });
});

test("fassade-reicht-zustandsfunktionen-weiter: tenantInactiveImZustand ist nur für einen nicht aktiven Mandanten wahr", () => {
  const tenantInactiveImZustand = ausDerFassade("tenantInactiveImZustand");
  const zustand = {
    tenants: [
      { id: MANDANT, status: "suspended" },
      { id: "t2", status: "active" },
    ],
  };
  assert.equal(tenantInactiveImZustand(zustand, MANDANT), true);
  assert.equal(tenantInactiveImZustand(zustand, "t2"), false);
  assert.equal(tenantInactiveImZustand(zustand, "t_unbekannt"), false);
});

test("fassade-reicht-zustandsfunktionen-weiter: was außerhalb des Speichers niemand braucht, reicht die Fassade nicht durch", () => {
  for (const name of ["applyOwnerIdentity", "canTransitionNumber", "claimOutageAlert", "actionItemKey"]) {
    assert.equal(fassade[name], undefined, `erwartet: src/store.js reicht ${name} nicht pauschal aus state-ops.js durch`);
  }
});

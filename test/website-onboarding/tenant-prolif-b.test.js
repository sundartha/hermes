import { test } from "node:test";
import assert from "node:assert/strict";
import { makeAccounts, makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { checkSubAlreadyMerged } from "../../src/kundenkonto/onboard-guard.ts";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { postJson } from "../anrufe/routen-server.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const SHARED_EMAIL = "shared@x";
const SUB_1 = "u1";
const SUB_2 = "u2";
const TENANT_1 = tenantIdForSubject(SUB_1);

async function speicherMitGemergtemZweitSub() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  return { store, runner };
}

async function onboardingStarten(store, queueProvisioning) {
  const router = makeOnboardRoutes({
    store,
    mandantZuAnmeldung: mandantZuAnmeldungIn(store),
    config: withConfigNamespaces({
      maxNumbersPerTenant: 1,
      provisioningEnabled: true,
      provisioningCountry: "DE",
      geoEnabled: false,
      defaultTenantBudgetCents: 0,
    }),
    audit: () => {},
    provisioning: { queueProvisioning, runProvisioningDrainExclusive: async () => {} },
    operatorAuth: operatorAuthPassThrough(),
  });
  const app = await startRouterApp(router);
  const senden = async (pfad, body) => {
    const res = await postJson(`${app.base}${pfad}`, body);
    return { status: res.status, body: await res.json() };
  };
  return { senden, close: app.close };
}

async function gespeicherterBestand(store, runner) {
  await store.schreibvorgaengeAbwarten();
  const zweite = makePgStore(runner);
  await zweite.init();
  return {
    tenants: (await zweite.mandantenSperren()).map(({ id }) => id).sort(),
    nummern: (await zweite.alleNummern()).map(({ id }) => id).sort(),
  };
}

test("tenant-prolif-b: ein Login nach dem Start ist ohne Neustart und ohne Bindung im Speicher aufloesbar (kein Race)", async () => {
  const { store } = await speicherMitGemergtemZweitSub();
  assert.equal(await mandantZuAnmeldungIn(store)(SUB_2), TENANT_1, "gemergter sub sofort aufloesbar (ohne reinit)");
  assert.equal(await mandantZuAnmeldungIn(store)(SUB_1), TENANT_1, "Primaer-sub sofort aufloesbar (ohne reinit)");
});

for (const [fall, { sub, tenantId, gefunden }, ergebnis] of [
  ["Ein Login, der zu einem anderen Kunden gehoert, wird abgelehnt", { sub: "u2", tenantId: "t_u2", gefunden: "t_u1" }, { status: 409, error: "sub_already_merged" }],
  ["Ein Login, der zum eigenen Kunden gehoert, darf weiter", { sub: "u1", tenantId: "t_u1", gefunden: "t_u1" }, null],
  ["Ein unbekannter Login darf weiter", { sub: "u3", tenantId: "t_u3", gefunden: null }, null],
  ["Eine Anmeldung durch den Betreiber ohne Login darf weiter", { sub: null, tenantId: "t_betreiber", gefunden: "t_u1" }, null],
]) {
  test(`checkSubAlreadyMerged: ${fall}`, async () => {
    assert.deepEqual(await checkSubAlreadyMerged({ sub, tenantId, mandantZuAnmeldung: async () => gefunden }), ergebnis);
  });
}

test("[NIE1] vollstaendige, sonst gueltige Onboard-Anfrage eines gemergten Zweit-sub -> 409 mit der Kennung sub_already_merged, Tenants, Nummern und Nummernkauf bleiben unberuehrt", async () => {
  const { store, runner } = await speicherMitGemergtemZweitSub();
  const bestandVorher = await gespeicherterBestand(store, runner);
  const kaeufe = [];
  const onboarding = await onboardingStarten(store, async (numberId) => {
    kaeufe.push(numberId);
    return { ok: true, wert: { jobId: "job_prolif" } };
  });
  try {
    const antwort = await onboarding.senden("/api/onboard", { idpSubject: SUB_2, firstName: "Zweit", lastName: "Konto" });
    assert.deepEqual(antwort, { status: 409, body: { error: "sub_already_merged" } });
    assert.deepEqual(await gespeicherterBestand(store, runner), bestandVorher, "Tenants und Nummern unveraendert");
    assert.deepEqual(kaeufe, [], "kein Nummernkauf angestossen");
  } finally {
    await onboarding.close();
  }
});

test("POST /api/onboard: Nimmt die Warteschlange den Nummernkauf nicht auf, antwortet Hermes 503 persistence_failed", async () => {
  const { store } = await makePgTestStore();
  const onboarding = await onboardingStarten(store, async () => ({ ok: false, fehler: "persist_error" }));
  try {
    assert.deepEqual(await onboarding.senden("/api/onboard", { tenantId: "t_schlange" }), { status: 503, body: { error: "persistence_failed" } });
  } finally {
    await onboarding.close();
  }
});

test("Fehlertabelle POST /api/onboard/retry: ungueltige tenantId und fehlender Subscriber geben Kennungen", async () => {
  const { store } = await makePgTestStore();
  const onboarding = await onboardingStarten(store, async () => ({ ok: false, fehler: "persist_error" }));
  try {
    assert.deepEqual(
      await onboarding.senden("/api/onboard/retry", { tenantId: "t mit leer" }),
      { status: 400, body: { error: "invalid_tenant_id" } },
      "ungueltige tenantId: 400 invalid_tenant_id",
    );
    assert.deepEqual(
      await onboarding.senden("/api/onboard/retry", { tenantId: "t_ohne_abo" }),
      { status: 403, body: { error: "no_verified_subscriber" } },
      "ohne aktiven, verifizierten Subscriber: 403 no_verified_subscriber",
    );
  } finally {
    await onboarding.close();
  }
});

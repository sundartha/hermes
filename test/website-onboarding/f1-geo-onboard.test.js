import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

async function startOnboardApp() {
  const { store } = await makePgTestStore();
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      config: withConfigNamespaces({
        maxNumbersPerTenant: 5,
        provisioningEnabled: false,
        provisioningCountry: "DE",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning: {
        queueProvisioning: async () => ({ ok: true, jobId: "job_test1" }),
        runProvisioningDrainExclusive: async () => {},
      },
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    nummer: async (id) => (await store.alleNummern()).find((n) => n.id === id),
    kunde: (tenantId) => store.kunde(tenantId),
    close: () => new Promise((r) => server.close(r)),
  };
}

const postJson = (app, body) =>
  abrufMitFrist(`${app.base}/api/onboard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("Onboard mit body.country=FR -> tenant.country/timezone und number.country, ohne Sprache", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, { tenantId: "t_fr", country: "FR" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.country, "FR");
    assert.equal("language" in json, false);

    const tenant = (await app.kunde("t_fr"));
    assert.equal(tenant.country, "FR", "tenant.country persistiert");
    assert.equal(tenant.timezone, "Europe/Paris", "tenant.timezone persistiert");
    const num = (await app.nummer(json.numberId));
    assert.equal(num.country, "US", "number.country persistiert");
    assert.equal("language" in num, false);
  } finally {
    await app.close();
  }
});

test("Zwei gleichzeitige Anmeldungen aus Frankreich und Großbritannien behalten je ihr Land, ihre Zeitzone und ihre Nummer", async () => {
  const app = await startOnboardApp();
  try {
    const [frRes, gbRes] = await Promise.all([
      postJson(app, { tenantId: "t_par_fr", country: "FR" }),
      postJson(app, { tenantId: "t_par_gb", country: "GB" }),
    ]);
    assert.equal(frRes.status, 200);
    assert.equal(gbRes.status, 200);
    const frJson = await frRes.json();
    const gbJson = await gbRes.json();
    assert.equal(frJson.country, "FR");
    assert.equal(gbJson.country, "GB");

    assert.equal((await app.kunde("t_par_fr")).timezone, "Europe/Paris");
    assert.equal((await app.kunde("t_par_gb")).timezone, "Europe/London");
    assert.equal((await app.nummer(frJson.numberId)).country, "US");
    assert.equal((await app.nummer(gbJson.numberId)).country, "GB");
    assert.notEqual(frJson.numberId, gbJson.numberId, "keine geteilte Nummer zwischen den Tenants");
  } finally {
    await app.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { postJson } from "../anrufe/routen-server.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

async function startOnboardApp() {
  const { store } = await makePgTestStore();
  return startRouterApp(
    makeOnboardRoutes({
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      config: withConfigNamespaces({
        maxNumbersPerTenant: 1,
        provisioningEnabled: false,
        provisioningCountry: "DE",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
}

test("AUTH-P4-7: ungueltige tenantId/idpSubject -> 400 mit Kennung, erlaubt sind hoechstens 254 Zeichen", async () => {
  const LAENGSTE_ERLAUBTE_KENNUNG = "a".repeat(254);
  const ZU_LANGE_KENNUNG = `${LAENGSTE_ERLAUBTE_KENNUNG}a`;
  const app = await startOnboardApp();
  try {
    for (const tenantId of ["a b", ZU_LANGE_KENNUNG]) {
      const badTenant = await postJson(`${app.base}/api/onboard`, { tenantId });
      assert.equal(badTenant.status, 400);
      assert.deepEqual(await badTenant.json(), { error: "invalid_tenant_id" });
    }

    for (const idpSubject of ["a b", ZU_LANGE_KENNUNG]) {
      const badSub = await postJson(`${app.base}/api/onboard`, { idpSubject, tenantId: "t_ok" });
      assert.equal(badSub.status, 400);
      assert.deepEqual(await badSub.json(), { error: "invalid_idp_subject" });
    }

    const laengsteErlaubte = await postJson(`${app.base}/api/onboard`, { tenantId: LAENGSTE_ERLAUBTE_KENNUNG });
    assert.equal(laengsteErlaubte.status, 200, "254 Zeichen sind noch erlaubt");
  } finally {
    await app.close();
  }
});

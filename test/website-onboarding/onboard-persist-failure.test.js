import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

async function speicherOhneLesbareAnmeldungen() {
  const { store, db } = await makePgTestStore();
  await db.exec("ALTER TABLE account RENAME TO account_testaufbau_unlesbar");
  return { store, db };
}

test("Onboarding mit Anmeldung: kann die Kundensuche nicht lesen -> 503 persistence_failed, kein Kunde, keine Nummer", async () => {
  const { store, db } = await speicherOhneLesbareAnmeldungen();
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      config: withConfigNamespaces({
        maxNumbersPerTenant: 1,
        provisioningEnabled: false,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning: {
        queueProvisioning: async () => ({ ok: true, jobId: "job_test2" }),
        runProvisioningDrainExclusive: async () => {},
      },
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const zaehlen = async () => {
    const kunden = await db.query("SELECT count(*)::int AS n FROM tenant");
    const nummern = await db.query("SELECT count(*)::int AS n FROM number WHERE tenant_id IS NOT NULL");
    return { kunden: kunden.rows[0].n, vergebeneNummern: nummern.rows[0].n };
  };
  const vorher = await zaehlen();

  let unhandled = null;
  const onUnhandled = (reason) => (unhandled = reason);
  process.on("unhandledRejection", onUnhandled);
  const origError = console.error;
  console.error = () => {};

  try {
    let res;
    try {
      res = await abrufMitFrist(`${base}/api/onboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idpSubject: "sub-lesefehler" }),
      });
    } catch (fehler) {
      assert.fail(`POST /api/onboard antwortet bei einem Lesefehler der Kundensuche nicht: ${fehler.message}`);
    }
    const body = await res.json();
    assert.equal(res.status, 503, `Lesefehler der Kundensuche -> 503, erhalten ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.error, "persistence_failed", "dieselbe Kennung wie die übrigen Datenbankfehler der Route");
    assert.equal(unhandled, null, "kein unhandledRejection");

    assert.deepEqual(await zaehlen(), vorher, "ohne lesbare Kundensuche entsteht kein Kunde und wird keine Nummer vergeben");
  } finally {
    console.error = origError;
    process.removeListener("unhandledRejection", onUnhandled);
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

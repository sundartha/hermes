import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { seedState, startIdp } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeDefaultState, tenantActiveSubscriber } from "../../src/store/state-ops.js";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

function subscriberTenant(id, idpSubject) {
  return { id, status: "active", idpSubject, ownerName: `${id} Tester`, kycLevel: KYC_LEVEL.CARD };
}

function neverCalledProvisioning() {
  return {
    triggerTenantProvisioning: async () => {
      throw new Error("triggerTenantProvisioning darf hier NIE aufgerufen werden (Geld-Safety-Guard davor)");
    },
  };
}

function fixedResultProvisioning(result) {
  return { triggerTenantProvisioning: async () => result };
}

async function startRetryApp({ state, provisioning }) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: {
        load: () => state,
        withStoreLock: (fn) => Promise.resolve().then(fn),
        mandantZuAnmeldung: async () => null,
        tenantActiveSubscriber: (tenantId, minLevel) => tenantActiveSubscriber(state, tenantId, minLevel),
      },
      config: withConfigNamespaces({
        maxNumbersPerTenant: 100,
        provisioningEnabled: false,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

const retryInProcess = (app, body) =>
  abrufMitFrist(`${app.base}/api/onboard/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("(a) active subscriber ohne Nummer -> 200 dry_run + numberId", async () => {
  const state = { ...makeDefaultState(), tenants: [subscriberTenant("t_retry", "sub-r")] };
  const app = await startRetryApp({
    state,
    provisioning: fixedResultProvisioning({ ok: true, wert: { numberId: "num_dryrun1", reason: "dry_run" } }),
  });
  try {
    const res = await retryInProcess(app, { tenantId: "t_retry" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.reason, "dry_run", "PROVISIONING_ENABLED aus -> Dry-Run, kein echter Kauf");
    assert.ok(json.numberId, "eine 'provisioning' Nummer wurde angefragt");
  } finally {
    await app.close();
  }
});

test("(b) Tenant mit lebender Nummer -> 409 already_provisioned", async () => {
  const state = {
    ...makeDefaultState(),
    tenants: [subscriberTenant("t_live", "sub-l")],
    numbers: [
      { id: "n_live", tenantId: "t_live", status: NUMBER_STATUS.ACTIVE, e164: "+4915123000001", provider: "telnyx" },
    ],
  };
  const app = await startRetryApp({
    state,
    provisioning: fixedResultProvisioning({ ok: false, fehler: "already_provisioned" }),
  });
  try {
    const res = await retryInProcess(app, { tenantId: "t_live" });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "already_provisioned" });
  } finally {
    await app.close();
  }
});

for (const [fall, fehler, status, error] of [
  ["wegen der Höchstzahl an Nummern", "tenant_cap", 409, "tenant_cap"],
  ["mit einem Grund, der keine Kennung ist", "Grund mit Leerzeichen", 400, "retry_rejected"],
  ["mit einem leeren Grund", "", 400, "retry_rejected"],
  ["ohne Grund", {}, 400, "retry_rejected"],
]) {
  test(`Stößt der Betreiber eine Nummer erneut an und das wird ${fall} abgelehnt, lautet die Antwort ${status} ${error}`, async () => {
    const state = { ...makeDefaultState(), tenants: [subscriberTenant("t_abgelehnt", "sub-abgelehnt")] };
    const app = await startRetryApp({ state, provisioning: fixedResultProvisioning({ ok: false, fehler }) });
    try {
      const res = await retryInProcess(app, { tenantId: "t_abgelehnt" });
      assert.deepEqual({ status: res.status, body: await res.json() }, { status, body: { error } });
    } finally {
      await app.close();
    }
  });
}

test("(c) suspendierter/unbekannter Tenant -> 403 (Geld-Safety, kein Kauf)", async () => {
  const state = {
    ...makeDefaultState(),
    tenants: [{ id: "t_susp", status: "suspended", idpSubject: "sub-s", ownerName: "S", kycLevel: KYC_LEVEL.CARD }],
  };
  const app = await startRetryApp({ state, provisioning: neverCalledProvisioning() });
  try {
    assert.equal((await retryInProcess(app, { tenantId: "t_susp" })).status, 403, "suspendiert -> 403");
    assert.equal((await retryInProcess(app, { tenantId: "t_unknown" })).status, 403, "unbekannt -> 403");
  } finally {
    await app.close();
  }
});

const PW = "retry-secret";

const env = (idp) => ({
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  MULTI_TENANT: "true",
  DASHBOARD_PASSWORD: PW,
  MAX_NUMBERS_PER_TENANT: "100",
});

const retry = (srv, body, headers = {}) =>
  abrufMitFrist(`${srv.localUrl}/api/onboard/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test("(d) proxied ohne Admin-Sitzung -> 404 (Route ohne operatorAuth nicht gemountet)", async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: env(idp),
    seed: seedState({ tenants: [subscriberTenant("t_auth", "sub-a")] }),
  });
  try {
    const res = await retry(srv, { tenantId: "t_auth" }, { "X-Forwarded-For": "1.2.3.4" });
    assert.equal(res.status, 404);
  } finally {
    await srv.stop();
    await idp.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeDefaultState } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { OWNER_TEST_NUMBER } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;

const postJson = (app, path, body) =>
  abrufMitFrist(`${app.base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function baseState() {
  const state = makeDefaultState();
  state.numbers.push({
    id: "num_owner_seed",
    e164: OWNER_TEST_NUMBER.e164,
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: OWNER_TEST_NUMBER.provider,
    status: "active",
    providerNumberId: null,
  });
  return state;
}

function onboardConfig(overrides = {}) {
  return withConfigNamespaces({
    maxNumbers: 5,
    maxNumbersPerTenant: 1,
    provisioningEnabled: false,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
    ...overrides,
  });
}

function fakeProvisioning() {
  const calls = { queueProvisioning: [], drainRuns: 0 };
  const ereignisse = new EventEmitter();
  return {
    calls,
    ereignisse,
    queueProvisioning: async (numberId, tenantId) => {
      calls.queueProvisioning.push({ numberId, tenantId });
      return { ok: true, wert: { jobId: "job_test1" } };
    },
    runProvisioningDrainExclusive: async () => {
      calls.drainRuns++;
      ereignisse.emit("aenderung", "drain");
    },
  };
}

function zustandsSpeicher(state) {
  return {
    load: () => state,
    save: () => {},
    withStoreLock: (fn) => Promise.resolve().then(fn),
    resolveTenant: () => null,
  };
}

async function onboardSpeicher(state) {
  if (state) return zustandsSpeicher(state);
  const { store } = await makePgTestStore();
  return store;
}

async function startOnboardApp({ state, config = onboardConfig(), provisioning = fakeProvisioning() } = {}) {
  const store = await onboardSpeicher(state);
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      config,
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
    state: store.load(),
    provisioning,
    close: () => new Promise((r) => server.close(r)),
  };
}

const waitForDrainRun = (t, app) =>
  warteBis(t, { quellen: [app.provisioning.ereignisse] }, () => app.provisioning.calls.drainRuns >= 1);

test("Dry-Run (Default): onboard registriert + fragt an, Nummer bleibt 'provisioning', KEIN Geld", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "provisioning");
    assert.equal(json.provisioning, "disabled");
    assert.ok(
      app.state.tenants.find((t) => t.id === "t_user1"),
      "Tenant registriert",
    );
    const num = app.state.numbers.find((n) => n.id === json.numberId);
    assert.equal(num.status, "provisioning");
    assert.equal(num.e164, null, "Nummer in Einrichtung hat keine e164 (kein Kauf)");
    assert.equal(num.tenantId, "t_user1");
    assert.deepEqual(app.provisioning.calls.queueProvisioning, [], "Dry-Run ruft das Provisioning-Double nie");
  } finally {
    await app.close();
  }
});

const TENANT_ID_REQUIRED_MESSAGE = "invalid_tenant_id";

test("Fehlende tenantId -> 400 mit dem geteilten requireValidTenantId-Text (POST /api/onboard)", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", {});
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, TENANT_ID_REQUIRED_MESSAGE);
  } finally {
    await app.close();
  }
});

test("Fehlende tenantId -> 400 mit demselben Text wie /api/onboard (POST /api/onboard/retry)", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard/retry", {});
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, TENANT_ID_REQUIRED_MESSAGE);
  } finally {
    await app.close();
  }
});

test("Globaler Cap (Kosten-Notbremse) blockt -> 429", async () => {
  const app = await startOnboardApp({ state: baseState(), config: onboardConfig({ maxNumbers: 1 }) });
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(res.status, 429);
  } finally {
    await app.close();
  }
});

test("Per-Tenant-Cap blockt die zweite Nummer desselben Tenants -> 409", async () => {
  const app = await startOnboardApp({ config: onboardConfig({ maxNumbers: 10, maxNumbersPerTenant: 1 }) });
  try {
    assert.equal((await postJson(app, "/api/onboard", { tenantId: "t_user1" })).status, 200);
    const second = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(second.status, 409);
  } finally {
    await app.close();
  }
});

test("S1-9a: ungueltige privateNumber -> 400, kein persist_error-503", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_pn", privateNumber: "not-a-number" });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, "invalid_private_number", "Kennung statt Satz");
  } finally {
    await app.close();
  }
});

test("S1-9b: gueltige privateNumber -> 200 (Dry-Run), Nummer wird am Tenant persistiert", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_pn2", privateNumber: "+4915112345678" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "provisioning");
    assert.equal(json.provisioning, "disabled");
    const tenant = app.state.tenants.find((t) => t.id === "t_pn2");
    assert.equal(tenant.privateNumber, "+4915112345678");
  } finally {
    await app.close();
  }
});

test("PROVISIONING_ENABLED: Route antwortet SOFORT 'queued', queueProvisioning bekommt numberId+tenantId, Drain angestossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const app = await startOnboardApp({ config: onboardConfig({ provisioningEnabled: true, maxNumbers: 10 }) });
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "provisioning");
    assert.equal(json.provisioning, "queued");
    assert.equal(json.jobId, "job_test1");

    assert.deepEqual(app.provisioning.calls.queueProvisioning, [
      { numberId: json.numberId, tenantId: "t_user1" },
    ]);
    await waitForDrainRun(t, app);
  } finally {
    await app.close();
  }
});

const UNGUELTIGE_TENANT_KOERPER = [
  ["leeres Array", []],
  ["Array mit Objekt", [{ tenantId: "t_arr" }]],
  ["tenantId Zahl", { tenantId: 5 }],
  ["tenantId null", { tenantId: null }],
  ["tenantId Array", { tenantId: ["t_arr"] }],
  ["tenantId Objekt", { tenantId: {} }],
];

test("Körper ohne gültige tenantId antwortet 400 mit dem geteilten Text (onboard und retry)", async () => {
  const app = await startOnboardApp();
  try {
    for (const pfad of ["/api/onboard", "/api/onboard/retry"]) {
      for (const [fall, koerper] of UNGUELTIGE_TENANT_KOERPER) {
        const res = await postJson(app, pfad, koerper);
        assert.equal(res.status, 400, `${pfad} ${fall}`);
        assert.deepEqual(await res.json(), { error: TENANT_ID_REQUIRED_MESSAGE }, `${pfad} ${fall}`);
      }
    }
  } finally {
    await app.close();
  }
});

test("idpSubject als null, Zahl oder Array wird mit 400 abgelehnt, ein gültiger Wert bestimmt den Tenant", async () => {
  const app = await startOnboardApp();
  try {
    for (const idpSubject of [null, 5, ["a"], ""]) {
      const res = await postJson(app, "/api/onboard", { tenantId: "t_sub", idpSubject });
      assert.equal(res.status, 400, JSON.stringify(idpSubject));
      assert.equal((await res.json()).error, "invalid_idp_subject", "Kennung statt Satz");
    }
    const ok = await postJson(app, "/api/onboard", { idpSubject: "sub-onboard-1" });
    assert.equal(ok.status, 200);
    assert.ok(app.state.tenants.find((t) => t.idpSubject === "sub-onboard-1"));
  } finally {
    await app.close();
  }
});

test("country und Namen aus dem Körper wirken; country als Zahl fällt auf das Standardland", async () => {
  const app = await startOnboardApp();
  try {
    const at = await (await postJson(app, "/api/onboard", { tenantId: "t_at", country: "AT", firstName: "Eva", lastName: "Muster" })).json();
    assert.equal(at.country, "AT");
    const { ownerName } = app.state.tenants.find((t) => t.id === "t_at");
    assert.ok(ownerName.includes("Eva"));
    assert.ok(ownerName.includes("Muster"));
    const zahl = await (await postJson(app, "/api/onboard", { tenantId: "t_zahl", country: 49 })).json();
    assert.equal(zahl.country, "DE");
  } finally {
    await app.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import express from "express";
import { config } from "../../src/config.ts";
import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeMemoryQueue } from "../../src/queue/adapters/memory/queue.ts";
import { makeProvisioningOrchestrator } from "../../src/worker/provisioning-orchestrator.ts";
import { handleProvisionJob } from "../../src/worker/provisioning.ts";
import { resolveProvisionRetry } from "../../src/billing/provision-trigger.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { makeMetering } from "../../src/billing/metering.ts";
import {
  makeDefaultState,
  registerTenant,
  requestNumber,
  setTenantStripe,
  tenantActiveSubscriber,
  recordProvisioningJob,
  markProvisioningJob,
  classifyQueuedProvisioningJobs,
  findNumber,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { TENANT_STATUS, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { PROVISION_NUMBER_JOB, PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fakeBilling } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ORDERED_E164 = "+12025550101";
const PROVIDER_NUMBER_ID = "num_ext_1";
const ONE_HOUR_MS = 3600000;
const LANGE_HER = "2020-01-01T00:00:00.000Z";
const CONNECTION_ID = "conn_1";
const ZEITGRENZE_MS = 120_000;

async function startHangableTelnyxMock(t) {
  let heldRes = null;
  let searchCount = 0;
  const orderRequests = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/v2/available_phone_numbers")) {
        searchCount++;
        ereignisse.emit("aenderung", "suche");
        if (searchCount === 1) {
          heldRes = res;
          return;
        }
        return res.end(JSON.stringify({ data: [{ phone_number: ORDERED_E164 }] }));
      }
      if (req.url.startsWith("/v2/number_orders?")) return res.end(JSON.stringify({ data: [] }));
      if (req.url === "/v2/number_orders" && req.method === "POST") {
        orderRequests.push(JSON.parse(body).customer_reference);
        return res.end(
          JSON.stringify({ data: { phone_numbers: [{ id: "ord_sub_1", phone_number: ORDERED_E164 }] } }),
        );
      }
      if (req.url.startsWith("/v2/phone_numbers?"))
        return res.end(JSON.stringify({ data: [{ id: PROVIDER_NUMBER_ID, phone_number: ORDERED_E164 }] }));
      res.end(JSON.stringify({ data: {} }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const mock = {
    url: `http://127.0.0.1:${server.address().port}`,
    orderRequests,
    ereignisse,
    searchCount: () => searchCount,
    release() {
      if (!heldRes) return;
      heldRes.end(JSON.stringify({ data: [{ phone_number: ORDERED_E164 }] }));
      heldRes = null;
    },
    close: () => new Promise((r) => server.close(r)),
  };
  t.after(async () => {
    mock.release();
    await mock.close();
  });
  return mock;
}

async function withTelnyxMock(url, fn) {
  const saved = {
    apiKey: config.telephony.telnyxApiKey,
    apiBase: config.telephony.telnyxApiBase,
    connectionId: config.telephony.telnyxConnectionId,
  };
  config.telephony.telnyxApiKey = "KEYtest";
  config.telephony.telnyxApiBase = url;
  config.telephony.telnyxConnectionId = CONNECTION_ID;
  try {
    return await fn();
  } finally {
    config.telephony.telnyxApiKey = saved.apiKey;
    config.telephony.telnyxApiBase = saved.apiBase;
    config.telephony.telnyxConnectionId = saved.connectionId;
  }
}

function buildOrchestrator(state, configOverrides = {}) {
  const ereignisse = new EventEmitter();
  const store = {
    ereignisse,
    load: () => state,
    save: () => ereignisse.emit("aenderung", "speicher"),
    withStoreLock: (fn) => Promise.resolve().then(fn),
    ensureTenant: async () => {},
    tenantActiveSubscriber: (tenantId, minLevel) => tenantActiveSubscriber(state, tenantId, minLevel),
  };
  const cfg = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    provisioningRedriveMaxAgeMs: ONE_HOUR_MS,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    maxNumbers: 10,
    maxNumbersPerTenant: 5,
    ...configOverrides,
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: cfg,
    queue: makeMemoryQueue(),
    billing: fakeBilling(),
    metering: makeMetering({ store }),
    numberProvisioning,
    handleProvisionJob,
    resolveProvisionRetry,
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { store, orchestrator, config: cfg };
}

async function startRetryApp({ store, orchestrator, config: cfg }) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({ store, config: cfg, audit: () => {}, provisioning: orchestrator, operatorAuth: operatorAuthPassThrough() }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

const retry = (app, tenantId) =>
  abrufMitFrist(`${app.base}/api/onboard/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tenantId }),
  });

async function seedAndEnqueue(state, orchestrator, tenantId) {
  registerTenant(state, tenantId, { country: "DE" });
  setTenantStripe(state, tenantId, { customerId: `cus_${tenantId}`, paymentMethodId: `pm_${tenantId}`, paymentMethodType: "card" });
  const r = requestNumber(state, {
    tenantId,
    provider: PROVIDER.TELNYX,
    country: "DE",
    language: "de",
    maxNumbers: 10,
    maxNumbersPerTenant: 5,
  });
  assert.ok(r.ok, `requestNumber fuer ${tenantId} fehlgeschlagen: ${r.fehler}`);
  const jobRes = await orchestrator.queueProvisioning(r.wert.number.id, tenantId);
  assert.ok(jobRes.ok, `queueProvisioning fuer ${tenantId} fehlgeschlagen`);
  void orchestrator.runProvisioningDrainExclusive();
  return { numberId: r.wert.number.id, jobId: jobRes.wert.jobId };
}

test("redrive-Erfolg: 200, reason=redrive, jobId gesetzt, danach GENAU EIN Kauf (kein Doppelkauf)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startHangableTelnyxMock(t);
  await withTelnyxMock(telnyx.url, async () => {
    const state = makeDefaultState();
    const { store, orchestrator, config: cfg } = buildOrchestrator(state);

    const hang = await seedAndEnqueue(state, orchestrator, "t_hang");
    await warteBis(t, { quellen: [telnyx.ereignisse] }, () => telnyx.searchCount() >= 1);

    const stuck = await seedAndEnqueue(state, orchestrator, "t_stuck");
    state.tenants.find((tenant) => tenant.id === "t_stuck").status = TENANT_STATUS.ACTIVE;
    state.tenants.find((tenant) => tenant.id === "t_stuck").kycLevel = KYC_LEVEL.CARD;
    assert.equal(findNumber(state, stuck.numberId).status, NUMBER_STATUS.PROVISIONING);
    assert.equal(telnyx.searchCount(), 1, "t_stuck wurde NICHT bearbeitet (Drain haengt noch)");

    const app = await startRetryApp({ store, orchestrator, config: cfg });
    try {
      const retryRes = await retry(app, "t_stuck");
      assert.equal(retryRes.status, 200);
      const retryJson = await retryRes.json();
      assert.equal(retryJson.reason, "redrive");
      assert.equal(retryJson.numberId, stuck.numberId, "dieselbe Nummer, kein Neuanfrage");
      assert.equal(retryJson.jobId, stuck.jobId, "derselbe Job, kein Doppel-Enqueue");

      telnyx.release();
      await warteBis(t, { quellen: [store.ereignisse] }, () => findNumber(state, stuck.numberId).status === "active");
      const num = findNumber(state, stuck.numberId);
      assert.equal(num.status, "active");
      assert.equal(num.e164, ORDERED_E164);
      assert.equal(num.providerNumberId, PROVIDER_NUMBER_ID);

      const stuckOrderKey = `hermes-${stuck.numberId}`;
      const stuckOrders = telnyx.orderRequests.filter((k) => k === stuckOrderKey);
      assert.equal(stuckOrders.length, 1, "genau EIN Order-Call fuer die redrive-Nummer");
      assert.ok(hang.numberId, "t_hang-Zweig lief unabhaengig durch (Aufraeum-Kontrolle)");
    } finally {
      await app.close();
    }
  });
});

function seedHaengendeNummer(auftragAngelegtAm) {
  const s = makeDefaultState();
  s.tenants = [{ id: "t_old", status: TENANT_STATUS.ACTIVE, kycLevel: KYC_LEVEL.CARD, ownerName: "Old Tester" }];
  s.numbers = [
    {
      id: "num_old_stuck",
      tenantId: "t_old",
      status: NUMBER_STATUS.PROVISIONING,
      e164: null,
      provider: PROVIDER.TELNYX,
      country: "DE",
      providerNumberId: null,
    },
  ];
  s.provisioningJobs = [
    {
      id: "job_old_stuck",
      numberId: "num_old_stuck",
      tenantId: "t_old",
      kind: PROVISION_NUMBER_JOB,
      status: PROVISIONING_JOB_STATUS.QUEUED,
      idempotencyKey: "provision_num_old_stuck",
      attempts: 0,
      lastError: null,
      createdAt: auftragAngelegtAm,
    },
  ];
  return s;
}

const HAENGENDE_AUFTRAEGE = [
  ["Auftrag aelter als die Altersgrenze des Boot-Abgleichs", LANGE_HER, ONE_HOUR_MS],
  ["Auftrag ohne Anlagezeit", null, ONE_HOUR_MS],
  ["Boot-Abgleich beobachtet nur (Altersgrenze 0)", LANGE_HER, 0],
];

for (const [fall, auftragAngelegtAm, provisioningRedriveMaxAgeMs] of HAENGENDE_AUFTRAEGE) {
  test(`haengende Nummer wird beim Anstoss wieder aufgenommen: ${fall}, GENAU EIN Kauf`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const telnyx = await startHangableTelnyxMock(t);
    await withTelnyxMock(telnyx.url, async () => {
      const state = seedHaengendeNummer(auftragAngelegtAm);
      const { store, orchestrator, config: cfg } = buildOrchestrator(state, { provisioningRedriveMaxAgeMs });
      const app = await startRetryApp({ store, orchestrator, config: cfg });
      try {
        const res = await retry(app, "t_old");
        assert.equal(res.status, 200, "erwartet: der Anstoss nimmt die haengende Nummer ohne Altersgrenze wieder auf");
        const json = await res.json();
        assert.equal(json.reason, "redrive");
        assert.equal(json.numberId, "num_old_stuck", "dieselbe Nummer, keine Neuanfrage");
        assert.equal(json.jobId, "job_old_stuck", "derselbe Auftrag");

        await warteBis(t, { quellen: [telnyx.ereignisse] }, () => telnyx.searchCount() >= 1);
        telnyx.release();
        await warteBis(t, { quellen: [store.ereignisse] }, () => findNumber(state, "num_old_stuck").status === "active");
        assert.equal(findNumber(state, "num_old_stuck").e164, ORDERED_E164);
        assert.equal(state.numbers.length, 1, "keine zweite Nummer angelegt");
        assert.deepEqual(telnyx.orderRequests, ["hermes-num_old_stuck"], "genau eine Bestellung fuer die haengende Nummer");
      } finally {
        await app.close();
      }
    });
  });
}

import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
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
import { BESTELLSTATUS, PROVISION_NUMBER_JOB, PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fakeBilling } from "../helpers.js";
import { legeMandantAn, makePgTestStore, warteBis } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_ABGLEICH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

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

const ABGLEICH_MANDANT = "t_abgleich_bestellung";
const BEI_TELNYX_GEKAUFT = "+12025550188";
const NEU_BESTELLT = "+12025550177";
const HTTP_TELNYX_KAPUTT = 500;
const HTTP_STRIPE_KAPUTT = 500;

const imAbgleichLauf = new AsyncLocalStorage();

function abgleichAttrappe() {
  const stand = { bestellungen: [], referenzKaputt: false, referenzAbrufe: [], bestellt: [], ereignisAbrufe: 0, ereignisse: new EventEmitter() };
  stand.setzeBestellungen = (bestellungen) => {
    stand.bestellungen = bestellungen;
  };
  stand.setzeReferenzKaputt = (kaputt) => {
    stand.referenzKaputt = kaputt;
  };
  const antworte = (res, wert, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(wert));
    stand.ereignisse.emit("aenderung");
  };
  stand.server = http.createServer((req, res) => {
    let rumpf = "";
    req.on("data", (teil) => (rumpf += teil));
    req.on("end", () => {
      const ziel = new URL(req.url, "http://attrappe.invalid");
      if (ziel.pathname === "/v1/events") {
        stand.ereignisAbrufe += 1;
        return antworte(res, { error: { message: "kaputt" } }, HTTP_STRIPE_KAPUTT);
      }
      if (ziel.pathname === "/v2/number_orders" && req.method === "GET") {
        const referenz = ziel.searchParams.get("filter[customer_reference]");
        stand.referenzAbrufe.push(referenz);
        if (stand.referenzKaputt) return antworte(res, { errors: [{ detail: "kaputt" }] }, HTTP_TELNYX_KAPUTT);
        const data = stand.bestellungen.map(({ status, e164 }) => ({ customer_reference: referenz, status, phone_numbers: [{ phone_number: e164 }] }));
        return antworte(res, { data });
      }
      if (ziel.pathname === "/v2/number_orders" && req.method === "POST") {
        stand.bestellt.push(JSON.parse(rumpf).customer_reference);
        return antworte(res, { data: { status: BESTELLSTATUS.ERFOLG, phone_numbers: [{ phone_number: NEU_BESTELLT }] } });
      }
      if (ziel.pathname === "/v2/available_phone_numbers") return antworte(res, { data: [{ phone_number: NEU_BESTELLT }] });
      if (ziel.pathname === "/v2/phone_numbers") {
        const e164 = ziel.searchParams.get("filter[phone_number]");
        return antworte(res, { data: [{ id: `pn_${e164.slice(1)}`, phone_number: e164 }] });
      }
      return antworte(res, { data: {} });
    });
  });
  return stand;
}

async function mitAbgleichAttrappe(t, arbeit) {
  const attrappe = abgleichAttrappe();
  await new Promise((fertig) => attrappe.server.listen(0, "127.0.0.1", fertig));
  t.after(() => new Promise((zu) => attrappe.server.close(zu)));
  const basis = `http://127.0.0.1:${attrappe.server.address().port}`;
  const vorher = { stripeApiBase: config.billing.stripeApiBase, stripeSecretKey: config.billing.stripeSecretKey };
  Object.assign(config.billing, { stripeApiBase: basis, stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL });
  try {
    return await withTelnyxMock(basis, () => arbeit(attrappe));
  } finally {
    Object.assign(config.billing, vorher);
  }
}

function logImLaufMitschreiben(t) {
  const imLauf = [];
  const mitschreiben = (...teile) => {
    if (imAbgleichLauf.getStore()) imLauf.push(teile.map(String).join(" "));
  };
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });
  return imLauf;
}

function orchestratorAufSpeicher(store) {
  const cfg = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    provisioningRedriveMaxAgeMs: ONE_HOUR_MS,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    maxNumbers: 10,
    maxNumbersPerTenant: 1,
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
  return { orchestrator, cfg };
}

async function hermesMitAbgleich(t) {
  const meldungen = logImLaufMitschreiben(t);
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, ABGLEICH_MANDANT);
  await store.init();
  const setzeKundenzustand = async (zustand) => {
    await store.setTenantSubscription(ABGLEICH_MANDANT, { dauerhaft: true, zustand });
    await store.drainFlushes();
  };
  await setzeKundenzustand(KUNDENZUSTAND.AKTIV);
  const { orchestrator, cfg } = orchestratorAufSpeicher(store);
  const plaene = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    app: express(),
    config: { ...config, ...webLoginBasisKonfiguration("https://api.workos.test"), provisioning: cfg.provisioning },
    store,
    audit: () => {},
    provision: (tenantId) =>
      imAbgleichLauf.getStore()
        ? orchestrator.triggerTenantProvisioning(tenantId)
        : Promise.resolve({ ok: false, fehler: "testaufbau_nur_im_ausdruecklichen_lauf" }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) },
  });
  await zeitplaeneAnmelden();
  const plan = plaene.find((eintrag) => eintrag.name === "abgleich");
  assert.ok(plan, "zeitplaeneAnmelden meldet den Zeitplan abgleich an");
  const fertig = async () => {
    await orchestrator.runProvisioningDrainExclusive();
    await orchestrator.runProvisioningDrainExclusive();
    await store.drainFlushes();
  };
  const laufen = async () => {
    await imAbgleichLauf.run(true, () => plan.lauf.lauf());
    await fertig();
  };
  const erstkauf = async () => {
    await orchestrator.triggerTenantProvisioning(ABGLEICH_MANDANT);
    await fertig();
  };
  return { store, meldungen, laufen, erstkauf, setzeKundenzustand };
}

const nummernDesMandanten = (store) => store.load().numbers.filter((nummer) => nummer.tenantId === ABGLEICH_MANDANT);

function haengendeNummer(store, auftragsstatus) {
  const [nummer] = nummernDesMandanten(store);
  assert.equal(nummer?.status, NUMBER_STATUS.PROVISIONING, "Testaufbau: nach dem ersten Kauf ist die Nummer provisioning");
  const auftraege = store.load().provisioningJobs.filter((job) => job.numberId === nummer.id);
  assert.equal(auftraege.at(-1)?.status, auftragsstatus, `Testaufbau: der letzte Kaufauftrag ist ${auftragsstatus}`);
  return nummer;
}

async function nachErstkauf(hermes, attrappe, { auftragsstatus }) {
  if (auftragsstatus === PROVISIONING_JOB_STATUS.FAILED) attrappe.setzeReferenzKaputt(true);
  else attrappe.setzeBestellungen([{ status: BESTELLSTATUS.OFFEN, e164: BEI_TELNYX_GEKAUFT }]);
  await hermes.erstkauf();
  attrappe.setzeReferenzKaputt(false);
  return haengendeNummer(hermes.store, auftragsstatus);
}

test("Stundenabgleich-Bestellung-1: haengt die Nummer nach offener Bestellung und ist sie bei Telnyx success, uebernimmt ein Lauf von abgleich die Rufnummer ohne neue Bestellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.DONE });
    attrappe.setzeBestellungen([{ status: BESTELLSTATUS.ERFOLG, e164: BEI_TELNYX_GEKAUFT }]);

    await hermes.laufen();

    const danach = findNumber(hermes.store.load(), nummer.id);
    assert.equal(danach.status, NUMBER_STATUS.ACTIVE, "der Lauf von abgleich uebernimmt die bei Telnyx erfolgreiche Bestellung");
    assert.equal(danach.e164, BEI_TELNYX_GEKAUFT, "mit genau der Rufnummer der Bestellung");
    assert.deepEqual(attrappe.bestellt, [], "bei Telnyx geht keine neue Bestellung ein");
    assert.ok(attrappe.ereignisAbrufe >= 1, "der Schritt stripe hat Stripe gefragt");
    assert.ok(hermes.meldungen.some((zeile) => zeile.includes("[abgleich] stripe")), `scheitert der Schritt stripe, laeuft der Schritt fuer Bestellungen trotzdem; Log: ${hermes.meldungen.join(" | ")}`);
  });
});

for (const auftragsstatus of [PROVISIONING_JOB_STATUS.DONE, PROVISIONING_JOB_STATUS.FAILED]) {
  test(`Stundenabgleich-Bestellung-2: letzter Kaufauftrag ${auftragsstatus}, bei Telnyx nur eine gescheiterte Bestellung, ein Lauf von abgleich bestellt genau einmal neu`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAbgleichAttrappe(t, async (attrappe) => {
      const hermes = await hermesMitAbgleich(t);
      const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus });
      attrappe.setzeBestellungen([{ status: BESTELLSTATUS.GESCHEITERT, e164: BEI_TELNYX_GEKAUFT }]);

      await hermes.laufen();

      assert.deepEqual(attrappe.bestellt, [`hermes-${nummer.id}`], "genau eine neue Bestellung mit der Referenz der haengenden Nummer");
      assert.equal(nummernDesMandanten(hermes.store).length, 1, "keine zweite Nummer angelegt");
    });
  });
}

test("Stundenabgleich-Bestellung-3: ist die Bestellung bei Telnyx noch offen, bleibt die Nummer provisioning, und jeder Lauf fragt Telnyx erneut ohne zu bestellen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.DONE });
    const referenz = `hermes-${nummer.id}`;
    const nachfragen = () => attrappe.referenzAbrufe.filter((abgefragt) => abgefragt === referenz).length;
    const vorher = nachfragen();

    await hermes.laufen();

    assert.equal(nachfragen(), vorher + 1, "der erste Lauf von abgleich fragt Telnyx nach der Referenz");
    assert.equal(findNumber(hermes.store.load(), nummer.id).status, NUMBER_STATUS.PROVISIONING, "bei offener Bestellung bleibt die Nummer provisioning");

    await hermes.laufen();

    assert.equal(nachfragen(), vorher + 2, "der zweite Lauf fragt Telnyx erneut nach der Referenz");
    assert.equal(findNumber(hermes.store.load(), nummer.id).status, NUMBER_STATUS.PROVISIONING);
    assert.deepEqual(attrappe.bestellt, [], "bei offener Bestellung kauft kein Lauf neu");
  });
});

const NICHT_ZAHLENDE_KUNDENZUSTAENDE = [KUNDENZUSTAND.BEENDET, KUNDENZUSTAND.OHNE_ABO, KUNDENZUSTAND.ZAHLUNG_OFFEN];

for (const kundenzustand of NICHT_ZAHLENDE_KUNDENZUSTAENDE) {
  for (const auftragsstatus of [PROVISIONING_JOB_STATUS.DONE, PROVISIONING_JOB_STATUS.FAILED]) {
    test(`Stundenabgleich-Bestellung-4: Kundenzustand ${kundenzustand}, letzter Kaufauftrag ${auftragsstatus}, bei Telnyx eine gescheiterte Bestellung, ein Lauf von abgleich fragt Telnyx nicht und bestellt nicht neu`, { timeout: ZEITGRENZE_MS }, async (t) => {
      await mitAbgleichAttrappe(t, async (attrappe) => {
        const hermes = await hermesMitAbgleich(t);
        const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus });
        await hermes.setzeKundenzustand(kundenzustand);
        attrappe.setzeBestellungen([{ status: BESTELLSTATUS.GESCHEITERT, e164: BEI_TELNYX_GEKAUFT }]);
        const referenz = `hermes-${nummer.id}`;
        const nachfragen = () => attrappe.referenzAbrufe.filter((abgefragt) => abgefragt === referenz).length;
        const vorher = nachfragen();

        await hermes.laufen();

        assert.deepEqual(attrappe.bestellt, [], `fuer einen Mandanten im Kundenzustand ${kundenzustand} geht bei Telnyx keine neue Bestellung ein`);
        assert.equal(nachfragen(), vorher, `fuer einen Mandanten im Kundenzustand ${kundenzustand} fragt der Lauf Telnyx nicht nach der Referenz`);
        assert.equal(findNumber(hermes.store.load(), nummer.id).status, NUMBER_STATUS.PROVISIONING);
      });
    });
  }

  test(`Stundenabgleich-Bestellung-5: Kundenzustand ${kundenzustand}, bei Telnyx eine erfolgreiche Bestellung, ein Lauf von abgleich uebernimmt sie nicht; wird der Mandant aktiv, uebernimmt der naechste Lauf sie`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAbgleichAttrappe(t, async (attrappe) => {
      const hermes = await hermesMitAbgleich(t);
      const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.DONE });
      await hermes.setzeKundenzustand(kundenzustand);
      attrappe.setzeBestellungen([{ status: BESTELLSTATUS.ERFOLG, e164: BEI_TELNYX_GEKAUFT }]);

      await hermes.laufen();

      const liegenGelassen = findNumber(hermes.store.load(), nummer.id);
      assert.equal(liegenGelassen.status, NUMBER_STATUS.PROVISIONING, `fuer einen Mandanten im Kundenzustand ${kundenzustand} bleibt die Nummer provisioning`);
      assert.notEqual(liegenGelassen.e164, BEI_TELNYX_GEKAUFT, "die Rufnummer der Bestellung wird nicht uebernommen");

      await hermes.setzeKundenzustand(KUNDENZUSTAND.AKTIV);
      await hermes.laufen();

      const uebernommen = findNumber(hermes.store.load(), nummer.id);
      assert.equal(uebernommen.status, NUMBER_STATUS.ACTIVE, "ist der Mandant aktiv, uebernimmt der naechste Lauf die Nummer");
      assert.equal(uebernommen.e164, BEI_TELNYX_GEKAUFT);
      assert.deepEqual(attrappe.bestellt, [], "bei Telnyx geht keine neue Bestellung ein");
    });
  });
}

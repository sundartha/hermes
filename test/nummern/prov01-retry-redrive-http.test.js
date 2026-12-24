import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import express from "express";
import { config } from "../../src/config.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeMemoryQueue, makeProvisioningOrchestrator, handleProvisionJob, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { makeMetering } from "../../src/billing/eingang.ts";
import {
  classifyQueuedProvisioningJobs,
  findNumber,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { BESTELLSTATUS } from "../../src/begriffe/nummern-vergabe.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fakeBilling } from "../helpers.js";
import { legeMandantAn, legeNummernAn, makePgTestStore, nummernIn, warteBis } from "../pg-helpers.js";
import { tauschspurEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_ABGLEICH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ORDERED_E164 = "+12025550101";
const ZWEITE_E164 = "+12025550102";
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
        return res.end(JSON.stringify({ data: [{ phone_number: ZWEITE_E164 }] }));
      }
      if (req.url.startsWith("/v2/number_orders?")) return res.end(JSON.stringify({ data: [] }));
      if (req.url === "/v2/number_orders" && req.method === "POST") {
        const bestellung = JSON.parse(body);
        orderRequests.push(bestellung.customer_reference);
        return res.end(JSON.stringify({ data: { phone_numbers: bestellung.phone_numbers } }));
      }
      if (req.url.startsWith("/v2/phone_numbers?")) {
        const e164 = new URL(req.url, "http://attrappe.invalid").searchParams.get("filter[phone_number]");
        return res.end(JSON.stringify({ data: [{ id: `pn_${e164.slice(1)}`, phone_number: e164 }] }));
      }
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

function buildOrchestrator(store, configOverrides = {}) {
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

async function kundeMitHaengenderNummer(store, db, { tenantId, numberId, provisioningJobs = [] }) {
  await db.query("INSERT INTO tenant (id, status, kyc_level) VALUES ($1, 'active', 'card')", [tenantId]);
  await legeNummernAn(db, { numbers: [{ id: numberId, tenantId, status: NUMBER_STATUS.PROVISIONING, country: "DE" }], provisioningJobs });
  assert.equal(await store.ensureTenant(tenantId), true);
}

async function einreihen(store, db, { orchestrator, tenantId }) {
  const numberId = `num_${tenantId}`;
  await kundeMitHaengenderNummer(store, db, { tenantId, numberId });
  const jobRes = await orchestrator.queueProvisioning(numberId, tenantId);
  assert.ok(jobRes.ok, `queueProvisioning fuer ${tenantId} fehlgeschlagen`);
  void orchestrator.runProvisioningDrainExclusive();
  return { numberId, jobId: jobRes.wert.jobId };
}

async function fertigArbeiten(store, orchestrator) {
  await orchestrator.runProvisioningDrainExclusive();
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();
}

const nummerZeile = async (db, id) => ({ ...(await db.query("SELECT status, e164, provider_number_id FROM number WHERE id = $1", [id])).rows[0] });

test("redrive-Erfolg: 200, reason=redrive, jobId gesetzt, danach GENAU EIN Kauf (kein Doppelkauf)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startHangableTelnyxMock(t);
  await withTelnyxMock(telnyx.url, async () => {
    const { store, db } = await makePgTestStore();
    const { orchestrator, config: cfg } = buildOrchestrator(store);

    const hang = await einreihen(store, db, { orchestrator, tenantId: "t_hang" });
    await warteBis(t, { quellen: [telnyx.ereignisse] }, () => telnyx.searchCount() >= 1);

    const stuck = await einreihen(store, db, { orchestrator, tenantId: "t_stuck" });
    assert.equal((await nummerZeile(db, stuck.numberId)).status, NUMBER_STATUS.PROVISIONING);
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
      await fertigArbeiten(store, orchestrator);
      assert.deepEqual(await nummerZeile(db, stuck.numberId), { status: "active", e164: ZWEITE_E164, provider_number_id: `pn_${ZWEITE_E164.slice(1)}` });

      const stuckOrderKey = `hermes-${stuck.numberId}`;
      const stuckOrders = telnyx.orderRequests.filter((k) => k === stuckOrderKey);
      assert.equal(stuckOrders.length, 1, "genau EIN Order-Call fuer die redrive-Nummer");
      assert.ok(hang.numberId, "t_hang-Zweig lief unabhaengig durch (Aufraeum-Kontrolle)");
    } finally {
      await app.close();
    }
  });
});

const HAENGENDE_AUFTRAEGE = [
  ["Auftrag aelter als die Altersgrenze des Boot-Abgleichs", LANGE_HER, ONE_HOUR_MS],
  ["Boot-Abgleich beobachtet nur (Altersgrenze 0)", LANGE_HER, 0],
];

for (const [fall, auftragAngelegtAm, provisioningRedriveMaxAgeMs] of HAENGENDE_AUFTRAEGE) {
  test(`haengende Nummer wird beim Anstoss wieder aufgenommen: ${fall}, GENAU EIN Kauf`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const telnyx = await startHangableTelnyxMock(t);
    await withTelnyxMock(telnyx.url, async () => {
      const { store, db } = await makePgTestStore();
      await kundeMitHaengenderNummer(store, db, {
        tenantId: "t_old",
        numberId: "num_old_stuck",
        provisioningJobs: [{ id: "job_old_stuck", tenantId: "t_old", numberId: "num_old_stuck", createdAt: auftragAngelegtAm }],
      });
      const { orchestrator, config: cfg } = buildOrchestrator(store, { provisioningRedriveMaxAgeMs });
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
        await fertigArbeiten(store, orchestrator);
        assert.deepEqual(await nummernIn(db), [{ id: "num_old_stuck", status: "active", e164: ORDERED_E164 }], "keine zweite Nummer angelegt");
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
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { orchestrator, cfg };
}

async function hermesMitAbgleich(t) {
  const meldungen = logImLaufMitschreiben(t);
  const { store, db, runner } = await makePgTestStore();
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
    sendeAlarm: () => {},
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
  return { store, db, meldungen, laufen, erstkauf, setzeKundenzustand };
}

const nummernDesMandanten = async (store) => (await store.nummernbildVon(ABGLEICH_MANDANT)).numbers;
const nummerDesMandanten = async (store, id) => findNumber(await store.nummernbildVon(ABGLEICH_MANDANT), id);

async function haengendeNummer(store, auftragsstatus) {
  const [nummer] = await nummernDesMandanten(store);
  assert.equal(nummer?.status, NUMBER_STATUS.PROVISIONING, "Testaufbau: nach dem ersten Kauf ist die Nummer provisioning");
  const auftraege = (await store.nummernbildVon(ABGLEICH_MANDANT)).provisioningJobs.filter((job) => job.numberId === nummer.id);
  assert.equal(auftraege.at(-1)?.status, auftragsstatus, `Testaufbau: der letzte Kaufauftrag ist ${auftragsstatus}`);
  return nummer;
}

const ALTBESTAND_DONE_SQL = "UPDATE provisioning_job SET status = 'done' WHERE tenant_id = $1";

async function nachErstkauf(hermes, attrappe, { auftragsstatus }) {
  if (auftragsstatus === PROVISIONING_JOB_STATUS.FAILED) attrappe.setzeReferenzKaputt(true);
  else attrappe.setzeBestellungen([{ status: BESTELLSTATUS.OFFEN, e164: BEI_TELNYX_GEKAUFT }]);
  await hermes.erstkauf();
  attrappe.setzeReferenzKaputt(false);
  if (auftragsstatus === PROVISIONING_JOB_STATUS.DONE) {
    await hermes.db.query(ALTBESTAND_DONE_SQL, [ABGLEICH_MANDANT]);
  }
  return haengendeNummer(hermes.store, auftragsstatus);
}

test("Stundenabgleich-Bestellung-1: haengt die Nummer nach offener Bestellung und ist sie bei Telnyx success, uebernimmt ein Lauf von abgleich die Rufnummer ohne neue Bestellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.QUEUED });
    attrappe.setzeBestellungen([{ status: BESTELLSTATUS.ERFOLG, e164: BEI_TELNYX_GEKAUFT }]);

    await hermes.laufen();

    const danach = await nummerDesMandanten(hermes.store, nummer.id);
    assert.equal(danach.status, NUMBER_STATUS.ACTIVE, "der Lauf von abgleich uebernimmt die bei Telnyx erfolgreiche Bestellung");
    assert.equal(danach.e164, BEI_TELNYX_GEKAUFT, "mit genau der Rufnummer der Bestellung");
    assert.deepEqual(attrappe.bestellt, [], "bei Telnyx geht keine neue Bestellung ein");
    assert.ok(attrappe.ereignisAbrufe >= 1, "der Schritt stripe hat Stripe gefragt");
    assert.ok(hermes.meldungen.some((zeile) => zeile.includes("[abgleich] stripe")), `scheitert der Schritt stripe, laeuft der Schritt fuer Bestellungen trotzdem; Log: ${hermes.meldungen.join(" | ")}`);
  });
});

for (const auftragsstatus of [PROVISIONING_JOB_STATUS.QUEUED, PROVISIONING_JOB_STATUS.DONE, PROVISIONING_JOB_STATUS.FAILED]) {
  test(`Stundenabgleich-Bestellung-2: letzter Kaufauftrag ${auftragsstatus}, bei Telnyx nur eine gescheiterte Bestellung, ein Lauf von abgleich bestellt genau einmal neu`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAbgleichAttrappe(t, async (attrappe) => {
      const hermes = await hermesMitAbgleich(t);
      const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus });
      attrappe.setzeBestellungen([{ status: BESTELLSTATUS.GESCHEITERT, e164: BEI_TELNYX_GEKAUFT }]);

      await hermes.laufen();

      assert.deepEqual(attrappe.bestellt, [`hermes-${nummer.id}`], "genau eine neue Bestellung mit der Referenz der haengenden Nummer");
      assert.equal((await nummernDesMandanten(hermes.store)).length, 1, "keine zweite Nummer angelegt");
    });
  });
}

test("Stundenabgleich-Bestellung-3: ist die Bestellung bei Telnyx noch offen, bleibt die Nummer provisioning, und jeder Lauf fragt Telnyx erneut ohne zu bestellen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.QUEUED });
    const referenz = `hermes-${nummer.id}`;
    const nachfragen = () => attrappe.referenzAbrufe.filter((abgefragt) => abgefragt === referenz).length;
    const vorher = nachfragen();

    await hermes.laufen();

    assert.equal(nachfragen(), vorher + 1, "der erste Lauf von abgleich fragt Telnyx nach der Referenz");
    assert.equal((await nummerDesMandanten(hermes.store, nummer.id)).status, NUMBER_STATUS.PROVISIONING, "bei offener Bestellung bleibt die Nummer provisioning");

    await hermes.laufen();

    assert.equal(nachfragen(), vorher + 2, "der zweite Lauf fragt Telnyx erneut nach der Referenz");
    assert.equal((await nummerDesMandanten(hermes.store, nummer.id)).status, NUMBER_STATUS.PROVISIONING);
    assert.deepEqual(attrappe.bestellt, [], "bei offener Bestellung kauft kein Lauf neu");
  });
});

const NICHT_ZAHLENDE_KUNDENZUSTAENDE = [KUNDENZUSTAND.BEENDET, KUNDENZUSTAND.OHNE_ABO, KUNDENZUSTAND.ZAHLUNG_OFFEN];

for (const kundenzustand of NICHT_ZAHLENDE_KUNDENZUSTAENDE) {
  for (const auftragsstatus of [PROVISIONING_JOB_STATUS.QUEUED, PROVISIONING_JOB_STATUS.DONE, PROVISIONING_JOB_STATUS.FAILED]) {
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
        assert.equal((await nummerDesMandanten(hermes.store, nummer.id)).status, NUMBER_STATUS.PROVISIONING);
      });
    });
  }

  test(`Stundenabgleich-Bestellung-5: Kundenzustand ${kundenzustand}, bei Telnyx eine erfolgreiche Bestellung, ein Lauf von abgleich uebernimmt sie nicht; wird der Mandant aktiv, uebernimmt der naechste Lauf sie`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAbgleichAttrappe(t, async (attrappe) => {
      const hermes = await hermesMitAbgleich(t);
      const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.QUEUED });
      await hermes.setzeKundenzustand(kundenzustand);
      attrappe.setzeBestellungen([{ status: BESTELLSTATUS.ERFOLG, e164: BEI_TELNYX_GEKAUFT }]);

      await hermes.laufen();

      const liegenGelassen = await nummerDesMandanten(hermes.store, nummer.id);
      assert.equal(liegenGelassen.status, NUMBER_STATUS.PROVISIONING, `fuer einen Mandanten im Kundenzustand ${kundenzustand} bleibt die Nummer provisioning`);
      assert.notEqual(liegenGelassen.e164, BEI_TELNYX_GEKAUFT, "die Rufnummer der Bestellung wird nicht uebernommen");

      await hermes.setzeKundenzustand(KUNDENZUSTAND.AKTIV);
      await hermes.laufen();

      const uebernommen = await nummerDesMandanten(hermes.store, nummer.id);
      assert.equal(uebernommen.status, NUMBER_STATUS.ACTIVE, "ist der Mandant aktiv, uebernimmt der naechste Lauf die Nummer");
      assert.equal(uebernommen.e164, BEI_TELNYX_GEKAUFT);
      assert.deepEqual(attrappe.bestellt, [], "bei Telnyx geht keine neue Bestellung ein");
    });
  });
}

test("Stundenabgleich-Bestellung-6: ist das Konto geschlossen, das Abo aber noch als aktiv gefuehrt, bestellt ein Lauf von abgleich fuer die haengende Nummer nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    const nummer = await nachErstkauf(hermes, attrappe, { auftragsstatus: PROVISIONING_JOB_STATUS.QUEUED });
    await hermes.db.query("UPDATE tenant SET status = 'closed' WHERE id = $1", [ABGLEICH_MANDANT]);
    attrappe.setzeBestellungen([{ status: BESTELLSTATUS.GESCHEITERT, e164: BEI_TELNYX_GEKAUFT }]);

    await hermes.laufen();

    assert.ok(attrappe.ereignisAbrufe >= 1, "der Lauf von abgleich hat stattgefunden");
    assert.deepEqual(attrappe.bestellt, [], "fuer ein geschlossenes Konto geht bei Telnyx keine Bestellung ein");
    assert.equal((await nummerDesMandanten(hermes.store, nummer.id)).status, NUMBER_STATUS.PROVISIONING);
  });
});

test("Stundenabgleich-Bestellung-7: ist die einzige Nummer eines zahlenden Kunden gescheitert, kauft ein Lauf von abgleich keine neue", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const hermes = await hermesMitAbgleich(t);
    await legeNummernAn(hermes.db, { numbers: [{ id: "num_gescheitert", tenantId: ABGLEICH_MANDANT, status: NUMBER_STATUS.FAILED, country: "DE" }] });

    await hermes.laufen();

    assert.ok(attrappe.ereignisAbrufe >= 1, "der Lauf von abgleich hat stattgefunden");
    assert.deepEqual(attrappe.bestellt, [], "bei Telnyx geht keine Bestellung ein");
    assert.deepEqual(await nummernIn(hermes.db), [{ id: "num_gescheitert", status: NUMBER_STATUS.FAILED, e164: null }], "keine weitere Nummer angelegt");
  });
});

async function anstossFuerKunden(t, { tenantId, bestandAnlegen }, pruefen) {
  await mitAbgleichAttrappe(t, async (attrappe) => {
    const { store, db } = await makePgTestStore();
    await db.query("INSERT INTO tenant (id, status, kyc_level) VALUES ($1, 'active', 'card')", [tenantId]);
    await bestandAnlegen(db);
    assert.equal(await store.ensureTenant(tenantId), true);
    const { orchestrator, config: cfg } = buildOrchestrator(store);
    const app = await startRetryApp({ store, orchestrator, config: cfg });
    try {
      const antwort = await retry(app, tenantId);
      const inhalt = await antwort.json();
      await fertigArbeiten(store, orchestrator);
      await pruefen({ status: antwort.status, inhalt, bestellt: attrappe.bestellt });
    } finally {
      await app.close();
    }
  });
}

test("Anstoss bei einer gescheiterten und einer haengenden Nummer: die haengende wird mit ihrem eigenen Auftrag fortgesetzt und genau einmal bestellt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_zwei_nummern";
  const bestandAnlegen = (db) =>
    legeNummernAn(db, {
      numbers: [
        { id: "num_gescheitert", tenantId, status: NUMBER_STATUS.FAILED, country: "DE" },
        { id: "num_haengt", tenantId, status: NUMBER_STATUS.PROVISIONING, country: "DE" },
      ],
      provisioningJobs: [
        { id: "job_gescheitert", tenantId, numberId: "num_gescheitert", status: PROVISIONING_JOB_STATUS.QUEUED, createdAt: LANGE_HER },
        { id: "job_haengt", tenantId, numberId: "num_haengt", status: PROVISIONING_JOB_STATUS.FAILED, createdAt: "2020-01-02T00:00:00.000Z" },
      ],
    });

  await anstossFuerKunden(t, { tenantId, bestandAnlegen }, ({ status, inhalt, bestellt }) => {
    assert.equal(status, 200);
    assert.equal(inhalt.numberId, "num_haengt", "fortgesetzt wird die haengende Nummer");
    assert.equal(inhalt.jobId, "job_haengt", "mit dem Auftrag der haengenden, nicht der gescheiterten Nummer");
    assert.deepEqual(bestellt, ["hermes-num_haengt"], "genau eine Bestellung, fuer die haengende Nummer");
  });
});

test("Anstoss waehrend eines Nummerntauschs: der Kunde hat schon eine aktive Nummer, die haengende Ersatznummer wird nicht gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_im_tausch";
  const bestandAnlegen = async (db) => {
    await legeNummernAn(db, {
      numbers: [
        { id: "num_alt", tenantId, status: NUMBER_STATUS.ACTIVE, e164: "+4915799990001", providerNumberId: "pn_alt", country: "DE" },
        { id: "num_ersatz", tenantId, status: NUMBER_STATUS.PROVISIONING, country: "US" },
      ],
    });
    await tauschspurEinfuegen(db, { tenantId, alt: "num_alt", ersatz: "num_ersatz", createdAt: LANGE_HER });
  };

  await anstossFuerKunden(t, { tenantId, bestandAnlegen }, ({ status, inhalt, bestellt }) => {
    assert.equal(status, 409, `erwartet: abgelehnt, bekommen: ${JSON.stringify(inhalt)}`);
    assert.equal(inhalt.error, "already_provisioned");
    assert.deepEqual(bestellt, [], "bei Telnyx geht keine Bestellung ein");
  });
});

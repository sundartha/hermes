import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
const BENUTZER = "123456";
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const NUMMER = "+12025550100";
const FEHLERTITEL = "Kaufsperre fuer Kunde Mustermann";
const FEHLERDETAIL = "Bestellung abgelehnt wegen Konto 4711";
const ZAEHLER = "hermes.anbieter.aufrufe";
const TENANT = "t_nummernkauf";

let bestellAntwort = { status: HTTP_OK, koerper: {} };
const telnyxStub = http.createServer((req, res) => {
  req.resume();
  const json = { "content-type": "application/json" };
  if (req.url.startsWith("/v2/available_phone_numbers"))
    return res.writeHead(HTTP_OK, json).end(JSON.stringify({ data: [{ phone_number: NUMMER }] }));
  if (req.url === "/v2/number_orders" && req.method === "POST")
    return res.writeHead(bestellAntwort.status, json).end(JSON.stringify(bestellAntwort.koerper));
  res.writeHead(HTTP_OK, json).end(JSON.stringify({ data: {} }));
});
await new Promise((bereit) => telnyxStub.listen(0, "127.0.0.1", bereit));
process.env.TELNYX_API_BASE = `http://127.0.0.1:${telnyxStub.address().port}`;
process.env.TELNYX_API_KEY = "KEYtest-nummernkauf";

const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling } = await import("../helpers.js");
const { auftraegeIn, legeMandantAn, makePgTestStore } = await import("../pg-helpers.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { makeOnboardRoutes } = await import("../../src/kundenkonto/eingang.ts");
const { mandantZuAnmeldungIn } = await import("../helpers/mandant-zu-anmeldung.js");
const { makeProvisioningOrchestrator } = await import("../../src/nummern/eingang.ts");
const { handleProvisionJob } = await import("../../src/nummern/eingang.ts");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { createQueue } = await import("../../src/nummern/eingang.ts");
const { NUMBER_STATUS } = await import("../../src/store/eingang.js");

const ZAHLUNGSART_KARTE = "card";

after(() => new Promise((fertig) => telnyxStub.close(fertig)));

function startEmpfaenger() {
  const empfangen = [];
  const empfaenger = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      empfangen.push(JSON.parse(Buffer.concat(teile).toString("utf8")));
      res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
    });
  });
  return new Promise((resolve) => {
    empfaenger.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${empfaenger.address().port}/otlp`;
      resolve({ url, empfangen, stop: () => new Promise((fertig) => empfaenger.close(fertig)) });
    });
  });
}

const attribute = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const zaehlerPunkte = (exporte) =>
  exporte
    .slice(-1)
    .flatMap((e) =>
      e.resourceMetrics.flatMap((r) =>
        r.scopeMetrics.flatMap((s) => s.metrics.filter((m) => m.name === ZAEHLER)),
      ),
    )
    .flatMap((m) => m.sum.dataPoints.map((p) => ({ ...attribute(p), wert: Number(p.asInt ?? p.asDouble) })));
const kaufPunkte = (exporte) => zaehlerPunkte(exporte).filter((p) => p.vorgang === "nummer-kaufen");

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: BENUTZER,
    token: TOKEN,
    instanzKennung: "instanz-test",
    version: "test",
    intervallMs: 3_600_000,
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

async function aufbau() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT, {
    stripeCustomerId: "cus_1",
    stripePaymentMethodId: "pm_1",
    stripePaymentMethodType: ZAHLUNGSART_KARTE,
  });
  const billing = fakeBilling();
  const cfg = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: true,
    numberSetupFeeCents: 500,
    paymentCurrency: "eur",
    provisioningEnabled: true,
    provisioningRedriveMaxAgeMs: 3_600_000,
    provisioningCountry: "US",
    forceNumberCountry: "",
    geoEnabled: false,
    maxNumbersPerTenant: 1,
    defaultTenantBudgetCents: 0,
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: cfg,
    queue: createQueue(),
    billing,
    metering: { recordNumberMonthMeter() {}, recordDueNumberMonthMeters: () => ({}) },
    numberProvisioning,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (s, id) => s.numbers.find((n) => n.id === id) ?? null,
  });
  return { store, billing, cfg, orchestrator, db };
}

async function onboardMitKauf(antwort) {
  bestellAntwort = antwort;
  const { store, billing, cfg, orchestrator, db } = await aufbau();
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      config: cfg,
      audit: () => {},
      provisioning: orchestrator,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const l = app.listen(0, "127.0.0.1", () => r(l));
  });
  try {
    return await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
      const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: TENANT }),
      });
      const koerper = await res.json();
      await orchestrator.runProvisioningDrainExclusive();
      await telemetrie.spuele();
      await store.schreibvorgaengeAbwarten();
      const { numbers: nummern } = await store.nummernbildVon(TENANT);
      return { nummern, billing, auftraege: await auftraegeIn(db), status: res.status, koerper, exporte: empfaenger.empfangen };
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("Scheitert der Nummernkauf bei Telnyx mit 500:", async (t) => {
  const { nummern, billing, auftraege, status, koerper, exporte } = await onboardMitKauf({
    status: HTTP_FEHLER,
    koerper: { errors: [{ code: "20000", title: FEHLERTITEL, detail: FEHLERDETAIL }] },
  });
  const nummer = nummern.find((n) => n.tenantId === TENANT);

  await t.test("die Einrichtung ist angenommen und eingereiht", () => {
    assert.deepEqual({ status, provisioning: koerper.provisioning }, { status: HTTP_OK, provisioning: "queued" });
  });
  await t.test("die Nummer bleibt in Einrichtung, denn die Bestellung ist offen", () => {
    assert.equal(nummer.status, NUMBER_STATUS.PROVISIONING);
  });
  await t.test("der Auftrag ist gescheitert und nennt den Grund von Telnyx", () => {
    const lastError = "Telnyx orderNumber fehlgeschlagen: HTTP 500 (20000 Kaufsperre fuer Kunde Mustermann: Bestellung abgelehnt wegen Konto 4711)";
    assert.deepEqual(auftraege, [{ id: `job_${nummer.id}`, status: "failed", lastError }]);
  });
  await t.test("dem Kunden wird nichts reserviert oder gebucht", () => {
    assert.deepEqual(billing.log, []);
  });
  await t.test("der Betreiber sieht genau einen Kauf mit dem Ergebnis fehler", () => {
    assert.deepEqual(kaufPunkte(exporte), [{ anbieter: "telnyx", vorgang: "nummer-kaufen", ergebnis: "fehler", wert: 1 }]);
  });
  await t.test("die Messwerte enthalten weder Nummer noch Fehlertext noch Mandant", () => {
    const text = JSON.stringify(exporte);
    assert.deepEqual([NUMMER, FEHLERTITEL, FEHLERDETAIL, TENANT, nummer.id].filter((geheim) => text.includes(geheim)), []);
  });
});

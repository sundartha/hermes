import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue } from "../../src/queue/registry.ts";
import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { makeProvisioningOrchestrator } from "../../src/worker/provisioning-orchestrator.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeConfigOverrides } from "../helpers.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const PLATZ_FUER_VIELE = 5;
const BESTAND = "t_bestand";
const NEU = "t_neu";
const BELEGT = { error: "tenant_cap" };
const VOLL = { error: "global_cap" };
const DECKE_SCHREIBEN = "INSERT INTO tenant_budget";
const NUMMER_SCHREIBEN = "INSERT INTO number";
const NUMMERN_SQL = "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id";
const AUFTRAEGE_SQL = "SELECT number_id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id";
const DECKEN_SQL =
  "SELECT budget_cents::int AS budget_cents, hard_cap_cents::int AS hard_cap_cents FROM tenant_budget WHERE tenant_id = $1";

function stoerbar(runner, stoerung) {
  const durchlassen = (sql) => {
    if (stoerung.beendet) throw new Error("Instanz beendet");
    if (stoerung.anweisungen.some((anweisung) => sql.includes(anweisung))) throw new Error("Datenbank weg");
  };
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          query: async (sql, werte) => {
            durchlassen(sql);
            return client.query(sql, werte);
          },
          exec: async (sql) => {
            durchlassen(sql);
            return client.exec(sql);
          },
        }),
      ),
  };
}

function auftragNurInDerDatenbank() {
  throw new Error("Testaufbau: der Auftrag entsteht in der Datenbank");
}

const nummerMitKennung = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

function konfiguration({ provisioningEnabled, maxNumbers }) {
  return withConfigNamespaces({
    ...basisKonfiguration.billing,
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    maxNumbers,
    maxNumbersPerTenant: 1,
  });
}

async function instanz(t, runner, { provisioningEnabled = true, maxNumbers = PLATZ_FUER_VIELE } = {}) {
  const stoerung = { anweisungen: [], beendet: false };
  const store = makePgStoreMitSperre(stoerbar(runner, stoerung));
  await store.init();
  const eingereiht = [];
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  t.mock.method(queue, "enqueue", async (auftrag) => void eingereiht.push(auftrag.payload.numberId));
  const config = konfiguration({ provisioningEnabled, maxNumbers });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config,
    queue,
    billing: {},
    metering: {},
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: () => ({ ok: false, fehler: "unbenutzt" }),
    audit: () => {},
    recordProvisioningJob: auftragNurInDerDatenbank,
    markProvisioningJob: () => null,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: nummerMitKennung,
  });
  const protokoll = [];
  const router = express.Router();
  router.use(
    makeOnboardRoutes({
      store,
      config,
      audit: (aktion) => protokoll.push(aktion),
      provisioning: {
        queueProvisioning: orchestrator.queueProvisioning,
        runProvisioningDrainExclusive: async () => {},
      },
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const app = await startRouterApp(router);
  t.after(app.close);

  async function onboard(tenantId) {
    const antwort = await abrufMitFrist(`${app.base}/api/onboard`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId, country: "DE" }),
    });
    const inhalt = await antwort.json();
    return { status: antwort.status, inhalt };
  }

  function imSpeicher(tenantId) {
    const { numbers } = store.load();
    return numbers.filter((nummer) => nummer.tenantId === tenantId).length;
  }

  return { store, stoerung, onboard, imSpeicher, eingereiht, protokoll };
}

async function aufbau(t, optionen) {
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const hermes = await instanz(t, runner, optionen);
  const zeilen = async (sql, tenantId) => (await db.query(sql, [tenantId])).rows;
  const bestand = async (tenantId) => ({
    nummern: await zeilen(NUMMERN_SQL, tenantId),
    auftraege: await zeilen(AUFTRAEGE_SQL, tenantId),
    decken: await zeilen(DECKEN_SQL, tenantId),
  });
  return { runner, hermes, bestand, fehlerausgabe };
}


const genauEine = (numberId) => ({
  nummern: [{ id: numberId, status: "provisioning" }],
  auftraege: [{ number_id: numberId, status: "queued" }],
  decken: [],
});

const ABGEWIESEN = { status: HTTP_SERVICE_UNAVAILABLE, inhalt: { error: "persistence_failed" } };






test("Ein neuer Kunde wird ohne Kostendecke angelegt: 200, eine Nummer, ein Auftrag, keine Zeile in tenant_budget", async (t) => {
  const { hermes, bestand } = await aufbau(t);

  const antwort = await hermes.onboard(NEU);

  const { numberId, provisioning } = antwort.inhalt;
  assert.deepEqual({ status: antwort.status, provisioning }, { status: HTTP_OK, provisioning: "queued" });
  assert.deepEqual(
    await bestand(NEU),
    genauEine(numberId),
    "SOLL: das Onboarding belegt keine Kostendecke vor (keine Zeile in tenant_budget)",
  );
  assert.deepEqual(hermes.eingereiht, [numberId]);
  assert.equal(hermes.imSpeicher(NEU), 1);
});

test("Ein gestörtes Schreiben in tenant_budget hält das Onboarding nicht auf", async (t) => {
  const { hermes, bestand } = await aufbau(t);
  hermes.stoerung.anweisungen.push(DECKE_SCHREIBEN);

  const antwort = await hermes.onboard(NEU);

  assert.equal(antwort.status, HTTP_OK, "SOLL: ohne Kostendecke hängt das Onboarding nicht an tenant_budget");
  assert.deepEqual(await bestand(NEU), genauEine(antwort.inhalt.numberId));
});

test("Absicherung: eine Nummer aus einem früheren Aufruf bleibt samt Auftrag stehen, die Antwort ist 409 tenant_cap", async (t) => {
  const { hermes, bestand } = await aufbau(t);
  const angelegt = await hermes.onboard(BESTAND);
  assert.equal(angelegt.status, HTTP_OK);

  const antwort = await hermes.onboard(BESTAND);

  assert.deepEqual(antwort, { status: HTTP_CONFLICT, inhalt: BELEGT });
  assert.equal(hermes.imSpeicher(BESTAND), 1);
  const { nummern, auftraege } = await bestand(BESTAND);
  assert.deepEqual({ nummern, auftraege }, {
    nummern: [{ id: angelegt.inhalt.numberId, status: "provisioning" }],
    auftraege: [{ number_id: angelegt.inhalt.numberId, status: "queued" }],
  });
});

test("An der plattformweiten Grenze bleibt es bei 429, und für den abgewiesenen Kunden entsteht keine Kostendecke", async (t) => {
  const { hermes, bestand } = await aufbau(t, { maxNumbers: 1 });
  assert.equal((await hermes.onboard(BESTAND)).status, HTTP_OK);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, { status: HTTP_TOO_MANY_REQUESTS, inhalt: VOLL });
  assert.deepEqual(
    await bestand(NEU),
    { nummern: [], auftraege: [], decken: [] },
    "SOLL: auch ein abgewiesener Kunde bekommt keine Kostendecke vorbelegt",
  );
  assert.equal(hermes.imSpeicher(BESTAND), 1);
});

test("Absicherung: scheitert schon das Schreiben der Nummer, antwortet die Route 503 und es bleibt keine Nummer im Speicher", async (t) => {
  const { hermes } = await aufbau(t);
  hermes.stoerung.anweisungen.push(NUMMER_SCHREIBEN);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  assert.equal(hermes.imSpeicher(NEU), 0);
  assert.deepEqual(hermes.eingereiht, []);
});

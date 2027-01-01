import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { once } from "node:events";

import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const HTTP_OK = 200;
const TENANT = "t_onboarding_ergaenzt";
const VORHANDENE_NUMMER = "+4915100000009";

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

async function zweiInstanzen({ ownerName = null, firstName = null, privateNumber = null } = {}) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  await db.query(
    `INSERT INTO tenant (id, status, country, timezone, owner_name, first_name, private_number)
     VALUES ($1, 'active', 'US', 'America/New_York', $2, $3, $4)`,
    [TENANT, ownerName, firstName, privateNumber],
  );
  const a = await instanz(runnerFuer(db));
  const b = await instanz(runnerFuer(db));
  return { a, b };
}

const PROVISIONING = {
  queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_onboarding_ergaenzt" } }),
  runProvisioningDrainExclusive: async () => {},
};

async function onboarden(store, body) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      operatorAuth: operatorAuthPassThrough(),
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      provisioning: PROVISIONING,
      audit: () => {},
      config: withConfigNamespaces({
        defaultTenantBudgetCents: 0,
        geoEnabled: false,
        forceNumberCountry: "",
        provisioningCountry: "DE",
        provisioningEnabled: true,
        maxNumbersPerTenant: 10,
      }),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const ONBOARDING = {
  tenantId: TENANT,
  firstName: "Ada",
  lastName: "Lovelace",
  country: "DE",
};

test("Kriterium 9: Onboarding auf A ergänzt einen bestehenden Kunden ohne Namen dauerhaft, B liest den Namen und Land/Zeitzone", async () => {
  const { a, b } = await zweiInstanzen();

  const antwort = await onboarden(a, ONBOARDING);

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const kunde = await b.kunde(TENANT);
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.firstName, "Ada");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
});

test("Kriterium 9: hat der bestehende Kunde schon Nummer und Namen, bleiben sie beim Onboarding unverändert, Land und Zeitzone kommen aus dem Onboarding", async () => {
  const { a, b } = await zweiInstanzen({
    ownerName: "Grace Hopper",
    firstName: "Grace",
    privateNumber: VORHANDENE_NUMMER,
  });

  const antwort = await onboarden(a, ONBOARDING);

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const kunde = await b.kunde(TENANT);
  assert.equal(kunde.privateNumber, VORHANDENE_NUMMER);
  assert.equal(kunde.ownerName, "Grace Hopper");
  assert.equal(kunde.firstName, "Grace");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
});

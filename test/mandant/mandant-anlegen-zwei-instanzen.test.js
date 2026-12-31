import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { once } from "node:events";

import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;

const mandantVon = (sub) => `t_${sub}`;

const runnerFuer = (db) => ({ withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) });

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

async function zweiInstanzen() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  const a = await instanz(runnerFuer(db));
  const b = await instanz(runnerFuer(db));
  return { db, a, b };
}

const PROVISIONING = {
  queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_mandant_anlegen" } }),
  runProvisioningDrainExclusive: async () => {},
};

async function anmelden(store, body) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      operatorAuth: operatorAuthPassThrough(),
      store,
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

async function zeilenAnzahl(db, id) {
  const [{ anzahl }] = (await db.query("SELECT count(*)::int AS anzahl FROM tenant WHERE id = $1", [id])).rows;
  return anzahl;
}

async function mandantLoeschen(db, id) {
  await db.query("DELETE FROM tenant WHERE id = $1", [id]);
}

const EVA = {
  idpSubject: "sub_anlegen_voll",
  firstName: "Eva",
  lastName: "Muster",
  country: "DE",
};

test("Mandant anlegen: ein gelöschter Kunde gilt auf B als unbekannt, und weder A noch B legen ihn wieder an", async () => {
  const { db, a, b } = await zweiInstanzen();
  const id = mandantVon(EVA.idpSubject);
  const antwort = await anmelden(a, EVA);
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  assert.equal(await b.ensureTenant(id), true);

  await mandantLoeschen(db, id);

  assert.equal(await b.ensureTenant(id), false);
  await a.tenantSubscription(id);
  await b.tenantSubscription(id);
  await Promise.allSettled([a.schreibvorgaengeAbwarten(), b.schreibvorgaengeAbwarten()]);
  assert.equal(await zeilenAnzahl(db, id), 0);
});

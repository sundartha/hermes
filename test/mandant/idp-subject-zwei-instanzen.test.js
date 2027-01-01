import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const ZEILE_SQL = `SELECT idp_subject FROM tenant WHERE id = $1`;

function runnerFuer(db) {
  const client = {
    query: (text, params) => db.query(text, params),
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

const konfiguration = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  provisioningEnabled: false,
  geoEnabled: false,
  provisioningCountry: "DE",
  forceNumberCountry: "",
  maxNumbersPerTenant: 5,
});

async function zweiInstanzen() {
  laufendeNummer += 1;
  const sub = `sub-idp-${laufendeNummer}`;
  const tenant = tenantIdForSubject(sub);
  await gemeinsam.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [tenant]);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  return { a, b, tenant, sub };
}

async function onboard(speicher, koerper) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      mandantZuAnmeldung: mandantZuAnmeldungIn(speicher),
      config: konfiguration,
      audit: () => {},
      provisioning: {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    return await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ country: "DE", ...koerper }),
    });
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const gespeichert = async (tenantId) => {
  const { rows } = await gemeinsam.query(ZEILE_SQL, [tenantId]);
  return rows[0].idp_subject;
};

test("Kriterium 2: die idp_subject von A findet eine schon laufende Instanz B, ohne neu zu starten", async () => {
  const { a, b, tenant, sub } = await zweiInstanzen();

  await onboard(a, { idpSubject: sub });
  await a.schreibvorgaengeAbwarten();

  assert.equal(await gespeichert(tenant), sub);
  assert.equal(await mandantZuAnmeldungIn(b)(sub), tenant);
});

test("Kriterium 3: ein Onboarding ohne idpSubject schreibt keine idp_subject", async () => {
  const { b, tenant } = await zweiInstanzen();

  const antwort = await onboard(b, { tenantId: tenant });
  await b.schreibvorgaengeAbwarten();

  assert.equal(antwort.status, 200);
  assert.equal(await gespeichert(tenant), null);
});

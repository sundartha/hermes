import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { once } from "node:events";

import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const TENANT = "t_onboarding_ergaenzt";
const EINGABE_NUMMER = "+49 151 1234-5678";
const GESPEICHERTE_NUMMER = "+4915112345678";
const VORHANDENE_NUMMER = "+4915100000009";
const ONBOARDING_SCHREIBEN = /^\s*UPDATE\s+tenant\b[\s\S]*\bowner_name\b/i;
const ZEILE_SQL = `SELECT owner_name, first_name, country, timezone, private_number FROM tenant WHERE id = $1`;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

async function zweiInstanzen({ ownerName = null, firstName = null, privateNumber = null } = {}, vorQueryA) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  await db.query(
    `INSERT INTO tenant (id, status, country, timezone, owner_name, first_name, private_number)
     VALUES ($1, 'active', 'US', 'America/New_York', $2, $3, $4)`,
    [TENANT, ownerName, firstName, privateNumber],
  );
  const a = await instanz(runnerFuer(db, vorQueryA));
  const b = await instanz(runnerFuer(db));
  return { db, a, b };
}

function provisioningZaehler() {
  const aufrufe = { eingereiht: 0 };
  return {
    aufrufe,
    provisioning: {
      queueProvisioning: async () => {
        aufrufe.eingereiht += 1;
        return { ok: true, wert: { jobId: "job_onboarding_ergaenzt" } };
      },
      runProvisioningDrainExclusive: async () => {},
    },
  };
}

async function onboarden(store, body, { provisioning, audit = () => {} }) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      operatorAuth: operatorAuthPassThrough(),
      store,
      provisioning,
      audit,
      config: withConfigNamespaces({
        defaultTenantBudgetCents: 0,
        geoEnabled: false,
        forceNumberCountry: "",
        provisioningCountry: "DE",
        provisioningEnabled: true,
        maxNumbersPerTenant: 10,
        maxNumbers: 100,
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
  privateNumber: EINGABE_NUMMER,
  firstName: "Ada",
  lastName: "Lovelace",
  country: "DE",
};

test("Kriterium 9: Onboarding auf A ergänzt einen bestehenden Kunden ohne Nummer und Namen dauerhaft, B liest die normalisierte Nummer, den Namen und Land/Zeitzone", async () => {
  const { db, a, b } = await zweiInstanzen();
  const { provisioning } = provisioningZaehler();

  const antwort = await onboarden(a, ONBOARDING, { provisioning });

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const kunde = await b.kunde(TENANT);
  assert.equal(kunde.privateNumber, GESPEICHERTE_NUMMER, "die normalisierte E.164-Form, nie die Eingabe");
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.firstName, "Ada");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
  const zeile = (await db.query(ZEILE_SQL, [TENANT])).rows[0];
  assert.equal(zeile.private_number, GESPEICHERTE_NUMMER);
});

test("Kriterium 9: hat der bestehende Kunde schon Nummer und Namen, bleiben sie beim Onboarding unverändert, Land und Zeitzone kommen aus dem Onboarding", async () => {
  const { a, b } = await zweiInstanzen({
    ownerName: "Grace Hopper",
    firstName: "Grace",
    privateNumber: VORHANDENE_NUMMER,
  });
  const { provisioning } = provisioningZaehler();

  const antwort = await onboarden(a, ONBOARDING, { provisioning });

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const kunde = await b.kunde(TENANT);
  assert.equal(kunde.privateNumber, VORHANDENE_NUMMER);
  assert.equal(kunde.ownerName, "Grace Hopper");
  assert.equal(kunde.firstName, "Grace");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
});

for (const [eingabe, privateNumber] of [["fehlt", undefined], ["ist leer", ""]]) {
  test(`Onboarding ohne private Nummer (Feld ${eingabe}) gelingt, speichert den Namen und lässt die private Nummer leer`, async () => {
    const { db, a } = await zweiInstanzen();
    const { provisioning } = provisioningZaehler();

    const antwort = await onboarden(a, { ...ONBOARDING, privateNumber }, { provisioning });

    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
    const zeile = (await db.query(ZEILE_SQL, [TENANT])).rows[0];
    assert.equal(zeile.owner_name, "Ada Lovelace");
    assert.equal(zeile.private_number, null);
  });
}

test("Kriterium 9: scheitert das Ergänzen in der Datenbank, antwortet das Onboarding 503 persistence_failed, stellt keine Nummer bereit und die Kundenzeile bleibt unverändert", async (t) => {
  const kaputt = { an: false };
  const { db, a } = await zweiInstanzen({}, (text) => {
    if (kaputt.an && ONBOARDING_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
  });
  const { aufrufe, provisioning } = provisioningZaehler();
  const ereignisse = [];
  t.mock.method(console, "error", () => {});

  kaputt.an = true;
  const antwort = await onboarden(a, ONBOARDING, { provisioning, audit: (art) => ereignisse.push(art) });
  kaputt.an = false;

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(antwort.body.error, "persistence_failed");
  assert.equal(aufrufe.eingereiht, 0, "keine Nummernbereitstellung");
  assert.equal(ereignisse.includes("onboard_request"), false, "keine Nummernbereitstellung");
  const zeile = (await db.query(ZEILE_SQL, [TENANT])).rows[0];
  assert.deepEqual(zeile, {
    owner_name: null,
    first_name: null,
    country: "US",
    timezone: "America/New_York",
    private_number: null,
  });
});

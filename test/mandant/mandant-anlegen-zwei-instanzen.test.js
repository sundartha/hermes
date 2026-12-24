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
const MANDANT_SCHREIBEN = /^\s*INSERT INTO tenant\b/;
const ZEILE_SQL = "SELECT status, owner_name, first_name, private_number, country, idp_subject FROM tenant WHERE id = $1";
const LEER_SQL = `SELECT status, owner_name IS NULL AS name_leer, private_number IS NULL AS nummer_leer
  FROM tenant WHERE id = $1`;

const mandantVon = (sub) => `t_${sub}`;

function runnerFuer(db, { scheitereBeimAnlegenVon = null } = {}) {
  let scheitern = scheitereBeimAnlegenVon !== null;
  const client = {
    query: async (text, params) => {
      if (scheitern && MANDANT_SCHREIBEN.test(text) && params?.[0] === scheitereBeimAnlegenVon) {
        scheitern = false;
        throw new Error("Anlegen abgelehnt");
      }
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

async function zweiInstanzen(optionenA) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  const a = await instanz(runnerFuer(db, optionenA));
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

async function zeile(db, id) {
  return (await db.query(ZEILE_SQL, [id])).rows[0];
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
  privateNumber: "+4915112345678",
  country: "DE",
};

test("Mandant anlegen: ein neuer Kunde meldet sich an, die Zeile hat Status active, Name, eigene Nummer, Land und Anmeldung", async () => {
  const { db, a } = await zweiInstanzen();

  const antwort = await anmelden(a, EVA);

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const gelesen = await zeile(db, mandantVon(EVA.idpSubject));
  assert.deepEqual(gelesen, {
    status: "active",
    owner_name: "Eva Muster",
    first_name: "Eva",
    private_number: "+4915112345678",
    country: "DE",
    idp_subject: "sub_anlegen_voll",
  });
});

test("Mandant anlegen: ein Kunde ohne Namen und ohne eigene Nummer bekommt Status active und echte NULL-Werte", async () => {
  const { db, a } = await zweiInstanzen();
  const sub = "sub_anlegen_leer";

  const antwort = await anmelden(a, { idpSubject: sub, country: "DE" });

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  const [gelesen] = (await db.query(LEER_SQL, [mandantVon(sub)])).rows;
  assert.deepEqual(gelesen, { status: "active", name_leer: true, nummer_leer: true });
});

test("Mandant anlegen: meldet sich derselbe Kunde über A und dann über B an, gibt es genau eine Zeile, und der erste Name bleibt", async () => {
  const { db, a, b } = await zweiInstanzen();
  const id = mandantVon(EVA.idpSubject);

  const erste = await anmelden(a, EVA);
  const zweite = await anmelden(b, { ...EVA, firstName: "Max", lastName: "Anders" });

  assert.equal(erste.status, HTTP_OK, JSON.stringify(erste.body));
  assert.equal(zweite.status, HTTP_OK, JSON.stringify(zweite.body));
  assert.equal(await zeilenAnzahl(db, id), 1);
  const gelesen = await zeile(db, id);
  assert.deepEqual([gelesen.owner_name, gelesen.first_name], ["Eva Muster", "Eva"]);
});

test("Mandant anlegen: legt A den Kunden an, kennt B ihn ohne Neustart samt Namen", async () => {
  const { a, b } = await zweiInstanzen();
  const id = mandantVon(EVA.idpSubject);

  const antwort = await anmelden(a, EVA);

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  assert.equal(await b.ensureTenant(id), true);
  assert.equal((await b.kunde(id)).ownerName, "Eva Muster");
});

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

test("Mandant anlegen: scheitert das Schreiben der Kundenzeile, antwortet die Anmeldung 503 ohne Zeile, und die nächste Anmeldung legt den Kunden an", async (t) => {
  const id = mandantVon(EVA.idpSubject);
  const { db, a } = await zweiInstanzen({ scheitereBeimAnlegenVon: id });
  t.mock.method(console, "error", () => {});

  const erste = await anmelden(a, EVA);

  assert.equal(erste.status, HTTP_SERVICE_UNAVAILABLE, JSON.stringify(erste.body));
  assert.equal(erste.body.error, "persistence_failed");
  assert.equal(await zeilenAnzahl(db, id), 0);

  const zweite = await anmelden(a, EVA);

  assert.equal(zweite.status, HTTP_OK, JSON.stringify(zweite.body));
  assert.equal((await zeile(db, id)).status, "active");
});

test("Mandant anlegen: eine neue Instanz an derselben Datenbank kennt den angelegten Kunden", async () => {
  const { db, a } = await zweiInstanzen();
  const id = mandantVon(EVA.idpSubject);
  const antwort = await anmelden(a, EVA);
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));

  const neu = await instanz(runnerFuer(db));

  assert.equal(await neu.ensureTenant(id), true);
});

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
const STANDARD_DECKE = 1700;
const PLATZ_FUER_VIELE = 5;
const BESTAND = "t_bestand";
const NEU = "t_neu";
const PERSISTENZ = { error: "Persistenz fehlgeschlagen" };
const BELEGT = { error: "Nummer-Anfrage abgelehnt (tenant_cap)" };
const VOLL = { error: "Nummer-Anfrage abgelehnt (global_cap)" };
const DECKE_SCHREIBEN = "INSERT INTO tenant_budget";
const NUMMER_LOESCHEN = "DELETE FROM number";
const NUMMER_SCHREIBEN = "INSERT INTO number";
const NUMMERN_SQL = "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id";
const AUFTRAEGE_SQL = "SELECT number_id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id";
const DECKEN_SQL =
  "SELECT budget_cents::int AS budget_cents, hard_cap_cents::int AS hard_cap_cents FROM tenant_budget WHERE tenant_id = $1";
const STANDARD_ZEILE = { budget_cents: STANDARD_DECKE, hard_cap_cents: STANDARD_DECKE };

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
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: STANDARD_DECKE,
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

const NICHTS = { nummern: [], auftraege: [], decken: [] };

const genauEine = (numberId) => ({
  nummern: [{ id: numberId, status: "requested" }],
  auftraege: [{ number_id: numberId, status: "queued" }],
  decken: [STANDARD_ZEILE],
});

const ABGEWIESEN = { status: HTTP_SERVICE_UNAVAILABLE, inhalt: PERSISTENZ };

async function keineSpurVon(tenantId, { hermes, bestand }) {
  assert.deepEqual(await bestand(tenantId), NICHTS);
  assert.equal(hermes.imSpeicher(tenantId), 0);
}

async function bestandUnberuehrt({ hermes, bestand, bestandNummer }) {
  assert.equal(hermes.imSpeicher(BESTAND), 1);
  assert.deepEqual(await bestand(BESTAND), genauEine(bestandNummer));
}

async function mitAbgewiesenemErstversuch(t) {
  const lauf = await aufbau(t);
  const { hermes } = lauf;
  hermes.stoerung.anweisungen.push(DECKE_SCHREIBEN);
  assert.deepEqual(await hermes.onboard(NEU), ABGEWIESEN);
  return lauf;
}

async function wiederholungGelingt(instanzDanach, bestand) {
  const antwort = await instanzDanach.onboard(NEU);
  const { numberId, provisioning } = antwort.inhalt;
  assert.deepEqual({ status: antwort.status, provisioning }, { status: HTTP_OK, provisioning: "queued" });
  assert.deepEqual(await bestand(NEU), genauEine(numberId));
  assert.deepEqual(instanzDanach.eingereiht, [numberId]);
  assert.equal(instanzDanach.imSpeicher(NEU), 1);
}

async function mitBestandUndGestoerterDecke(t, optionen) {
  const lauf = await aufbau(t, optionen);
  const { hermes } = lauf;
  const angelegt = await hermes.onboard(BESTAND);
  assert.equal(angelegt.status, HTTP_OK);
  hermes.eingereiht.length = 0;
  hermes.protokoll.length = 0;
  hermes.stoerung.anweisungen.push(DECKE_SCHREIBEN);
  return { ...lauf, bestandNummer: angelegt.inhalt.numberId };
}

test("AK1: scheitert die Vorbelegung, antwortet die Route 503 und die angefragte Nummer bleibt ohne Auftrag nirgends stehen", async (t) => {
  const lauf = await mitBestandUndGestoerterDecke(t);
  const { hermes, fehlerausgabe } = lauf;

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  await keineSpurVon(NEU, lauf);
  assert.deepEqual(hermes.eingereiht, []);
  assert.deepEqual(hermes.protokoll, []);
  await bestandUnberuehrt(lauf);
  assert.ok(
    fehlerausgabe.mock.calls.some(
      ({ arguments: teile }) => teile[0] === "[pg] tenant-budget fehlgeschlagen:" && teile[1] === "Datenbank weg",
    ),
  );
});

test("AK2: mit abgeschaltetem Provisioning antwortet die Route 503 und es bleibt keine Nummer stehen", async (t) => {
  const lauf = await aufbau(t, { provisioningEnabled: false });
  const { hermes } = lauf;
  hermes.stoerung.anweisungen.push(DECKE_SCHREIBEN);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  await keineSpurVon(NEU, lauf);
});

test("AK3: nach hartem Neustart legt der wiederholte Aufruf Decke, eine Nummer und einen Auftrag an", async (t) => {
  const { runner, hermes, bestand } = await mitAbgewiesenemErstversuch(t);
  const { stoerung } = hermes;
  stoerung.beendet = true;

  const neustart = await instanz(t, runner);

  await wiederholungGelingt(neustart, bestand);
});

test("AK4: ohne Neustart gelingt der wiederholte Aufruf an derselben Instanz mit genau einer Nummer und der Decke", async (t) => {
  const { hermes, bestand } = await mitAbgewiesenemErstversuch(t);
  hermes.stoerung.anweisungen.length = 0;

  await wiederholungGelingt(hermes, bestand);
});

test("Absicherung: eine Nummer aus einem früheren Aufruf bleibt samt Auftrag stehen, die Antwort ist 409 tenant_cap", async (t) => {
  const lauf = await mitBestandUndGestoerterDecke(t);

  const antwort = await lauf.hermes.onboard(BESTAND);

  assert.deepEqual(antwort, { status: HTTP_CONFLICT, inhalt: BELEGT });
  await bestandUnberuehrt(lauf);
});

test("Vorbelegung scheitert an der plattformweiten Grenze: 503 und keine fremde Nummer verschwindet", async (t) => {
  const lauf = await mitBestandUndGestoerterDecke(t, { maxNumbers: 1 });

  const antwort = await lauf.hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  await keineSpurVon(NEU, lauf);
  await bestandUnberuehrt(lauf);
});

test("Absicherung: an der plattformweiten Grenze bei gesunder Datenbank bleibt es bei 429 und die Decke steht", async (t) => {
  const { hermes, bestand } = await aufbau(t, { maxNumbers: 1 });
  assert.equal((await hermes.onboard(BESTAND)).status, HTTP_OK);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, { status: HTTP_TOO_MANY_REQUESTS, inhalt: VOLL });
  assert.deepEqual(await bestand(NEU), { ...NICHTS, decken: [STANDARD_ZEILE] });
  assert.equal(hermes.imSpeicher(BESTAND), 1);
});

test("Scheitert auch das Wegnehmen, bleibt es bei 503 und die Nummer steht ohne Auftrag in Datenbank und Speicher", async (t) => {
  const { hermes, bestand } = await aufbau(t);
  hermes.stoerung.anweisungen.push(DECKE_SCHREIBEN, NUMMER_LOESCHEN);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  const { nummern, auftraege } = await bestand(NEU);
  const zustaende = nummern.map((nummer) => nummer.status);
  assert.deepEqual({ zustaende, auftraege }, { zustaende: ["requested"], auftraege: [] });
  assert.equal(hermes.imSpeicher(NEU), 1);
  assert.deepEqual(hermes.eingereiht, []);
});

test("Absicherung: scheitert schon das Schreiben der Nummer, wird sie nicht weggenommen", async (t) => {
  const { hermes } = await aufbau(t);
  hermes.stoerung.anweisungen.push(NUMMER_SCHREIBEN, DECKE_SCHREIBEN);

  const antwort = await hermes.onboard(NEU);

  assert.deepEqual(antwort, ABGEWIESEN);
  assert.equal(hermes.imSpeicher(NEU), 1);
  assert.deepEqual(hermes.eingereiht, []);
});

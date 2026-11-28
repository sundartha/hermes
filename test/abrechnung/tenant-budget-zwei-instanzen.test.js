import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { makePostgresBudgetReserve } from "../../src/store.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { legeMandantAn, makePgStoreMitSperre, makePgTestStore, nutzungAuffrischenVon } from "../pg-helpers.js";
import { PRICES } from "../_prices.js";

const SCHREIBFEHLER_LOG = "[pg] tenant-budget fehlgeschlagen:";
const ONBOARD_DECKE = 777;

const MANDANT = "tenant_decke";
const ANDERER = "tenant_andere_decke";
const ZEILEN_SQL = "SELECT tenant_id, budget_cents::int AS budget, hard_cap_cents::int AS decke FROM tenant_budget ORDER BY tenant_id";
const DEFAULT_DECKE = 1000;
const CFG = { ...PRICES, defaultTenantBudgetCents: DEFAULT_DECKE, budgetMonthEnabled: false };

async function zweiInstanzen({ vorab } = {}) {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  if (vorab) await setzen(a, MANDANT, vorab);
  const b = makePgStoreMitSperre(runner);
  await b.init();
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, b, runner, zeilen };
}

const decke = (store, tenantId) => store.tenantBudgetSnapshot(tenantId, CFG).capCents;

async function setzen(store, tenantId, betraege) {
  store.setTenantBudget(tenantId, betraege);
  await store.drainFlushes();
}

test("Die Kostendecke, die Instanz A setzt, gilt fuer Instanz B nach dem Auffrischen ohne Neustart", async () => {
  const { a, b } = await zweiInstanzen();
  assert.equal(decke(b, MANDANT), DEFAULT_DECKE);
  await setzen(a, MANDANT, { budgetCents: 400, hardCapCents: 500 });
  assert.equal(await nutzungAuffrischenVon(b.load(), MANDANT), true);
  assert.equal(decke(b, MANDANT), 500);
});

test("Eine Instanz mit veralteter Kopie ueberschreibt beim Speichern die Kostendecke der anderen nicht", async () => {
  const { a, b, zeilen } = await zweiInstanzen({ vorab: { budgetCents: 1000, hardCapCents: 1000 } });
  await nutzungAuffrischenVon(b.load(), MANDANT);
  await setzen(a, MANDANT, { budgetCents: 400, hardCapCents: 500 });
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ tenant_id: MANDANT, budget: 400, decke: 500 }]);
});

test("Die Kostendecke eines Mandanten steht in der Datenbank und beruehrt die eines anderen nicht", async () => {
  const { a, zeilen } = await zweiInstanzen();
  await setzen(a, MANDANT, { budgetCents: 400, hardCapCents: 500 });
  await setzen(a, ANDERER, { budgetCents: 90, hardCapCents: 100 });
  await setzen(a, MANDANT, { budgetCents: 700, hardCapCents: 800 });
  assert.deepEqual(await zeilen(), [
    { tenant_id: ANDERER, budget: 90, decke: 100 },
    { tenant_id: MANDANT, budget: 700, decke: 800 },
  ]);
});

test("Die Anmelde-Vorbelegung legt die Standard-Decke an und ueberschreibt keine Decke einer anderen Instanz", async () => {
  const { a, b, zeilen } = await zweiInstanzen();
  b.load().tenantBudgets.push({ tenantId: MANDANT, budgetCents: 1000, hardCapCents: 1000 });
  await setzen(a, MANDANT, { budgetCents: 400, hardCapCents: 500 });
  await b.budgetVorbelegen(MANDANT);
  assert.deepEqual(await zeilen(), [{ tenant_id: MANDANT, budget: 400, decke: 500 }]);
  assert.equal(decke(b, MANDANT), 500);
  b.load().tenantBudgets.push({ tenantId: ANDERER, budgetCents: 1000, hardCapCents: 1000 });
  await b.budgetVorbelegen(ANDERER);
  assert.deepEqual((await zeilen()).map((zeile) => [zeile.tenant_id, zeile.decke]), [
    [ANDERER, 1000],
    [MANDANT, 500],
  ]);
});

test("Die Kostenplan-Ableitung schreibt die abgeleitete Decke und liest sie die andere Instanz", async () => {
  const { a, b } = await zweiInstanzen();
  const mandant = a.load().tenants.find((zeile) => zeile.id === MANDANT);
  mandant.stripePlanSlug = "starter";
  a.setTenantSubscription(MANDANT, { planSlug: "starter" });
  await a.drainFlushes();
  await nutzungAuffrischenVon(b.load(), MANDANT);
  assert.equal(decke(b, MANDANT), decke(a, MANDANT));
  assert.notEqual(decke(b, MANDANT), DEFAULT_DECKE);
});

const reservieren = (reserve, aenderung) =>
  reserve.reservieren({
    callId: "call_decke",
    tenantId: MANDANT,
    cents: 600,
    capCents: 100,
    ablaufS: 60,
    cfg: { budgetMonthEnabled: false },
    ...aenderung,
  });

test("Die Reserve in der Datenbank sperrt mit der Decke der Tabelle, auch wenn die Instanz eine hoehere kennt", async () => {
  const { a, runner } = await zweiInstanzen();
  await setzen(a, MANDANT, { budgetCents: 500, hardCapCents: 500 });
  const reserve = await makePostgresBudgetReserve(runner);
  assert.deepEqual(await reservieren(reserve, { capCents: 100000 }), {
    reserviert: false,
    grund: "decke",
    verbleibendCents: 500,
  });
});

test("Die Reserve in der Datenbank nimmt eine hoehere Decke der Tabelle an, auch wenn die Instanz eine niedrigere kennt", async () => {
  const { a, runner } = await zweiInstanzen();
  await setzen(a, MANDANT, { budgetCents: 5000, hardCapCents: 5000 });
  const reserve = await makePostgresBudgetReserve(runner);
  assert.deepEqual(await reservieren(reserve, { capCents: 100 }), { reserviert: true });
});

test("Ohne Zeile in der Tabelle gilt fuer die Reserve die Decke, die der Aufrufer nennt", async () => {
  const { runner } = await zweiInstanzen();
  const reserve = await makePostgresBudgetReserve(runner);
  assert.deepEqual(await reservieren(reserve, { capCents: 100 }), {
    reserviert: false,
    grund: "decke",
    verbleibendCents: 100,
  });
  assert.deepEqual(await reservieren(reserve, { capCents: 600, callId: "call_decke_zwei" }), { reserviert: true });
});

test("Ein Mandant ohne Zeile in der Tabelle behaelt nach dem Auffrischen die Standard-Decke", async () => {
  const { b } = await zweiInstanzen();
  assert.equal(await nutzungAuffrischenVon(b.load(), ANDERER), true);
  assert.equal(decke(b, ANDERER), DEFAULT_DECKE);
});

test("Ohne Kostenplan wird keine Decke abgeleitet und keine Zeile geschrieben", async () => {
  const { a, zeilen } = await zweiInstanzen();
  a.setTenantSubscription(MANDANT, { numberSetupFeeExempt: true });
  await a.drainFlushes();
  assert.deepEqual(await zeilen(), []);
});

test("Die Vorbelegung ohne eigene Decke im Speicher schreibt nichts", async () => {
  const { b, zeilen } = await zweiInstanzen();
  await b.budgetVorbelegen(MANDANT);
  assert.deepEqual(await zeilen(), []);
  assert.equal(decke(b, MANDANT), DEFAULT_DECKE);
});

test("Scheitert das Schreiben der Decke, steht der Fehler im Log, der Aufrufer bekommt keinen und die Instanz behaelt die Decke", async (t) => {
  const { a, runner } = await zweiInstanzen();
  const ausfall = { an: false };
  const kaputt = {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          query: async (text, werte) => {
            if (ausfall.an && text.includes("INSERT INTO tenant_budget")) throw new Error("Datenbank weg");
            return client.query(text, werte);
          },
          exec: client.exec,
        }),
      ),
  };
  const c = makePgStoreMitSperre(kaputt);
  await c.init();
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  ausfall.an = true;
  const zeile = c.setTenantBudget(MANDANT, { budgetCents: 40, hardCapCents: 50 });
  await c.drainFlushes();
  assert.deepEqual(zeile, { tenantId: MANDANT, budgetCents: 40, hardCapCents: 50 });
  assert.ok(
    fehlerausgabe.mock.calls.some(
      ({ arguments: teile }) => teile[0] === SCHREIBFEHLER_LOG && teile[1] === "Datenbank weg",
    ),
  );
  assert.equal(decke(c, MANDANT), 50);
  assert.equal(decke(a, MANDANT), DEFAULT_DECKE);
});

async function onboard(speicher, tenantId) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      config: withConfigNamespaces({
        ...OHNE_EL_ZUGANG,
        provisioningEnabled: false,
        geoEnabled: false,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        maxNumbers: 10,
        maxNumbersPerTenant: 5,
        defaultTenantBudgetCents: ONBOARD_DECKE,
      }),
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
      body: JSON.stringify({ country: "DE", tenantId }),
    });
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

test("Die Anmeldung legt die Standard-Decke des neuen Mandanten in der Tabelle an", async () => {
  const { b, zeilen } = await zweiInstanzen();
  assert.equal((await onboard(b, "tenant_neu_decke")).status, 200);
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ tenant_id: "tenant_neu_decke", budget: ONBOARD_DECKE, decke: ONBOARD_DECKE }]);
});

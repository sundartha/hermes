import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kundeAttrappe } from "../helpers.js";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const STREAM_TOKEN_LENGTH = 32;
const STREAM_TOKEN = "s".repeat(STREAM_TOKEN_LENGTH);
const FOREIGN = "tenant_foreign";
const FUTURE = "2999-01-01T00:00:00.000Z";
const PAST = "2000-01-01T00:00:00.000Z";
const MOCK_RESERVATION_CENTS = 60;
const PRIVATE_NUMMER = "+4915112345678";

function makeCall(id, tenantId) {
  return { id, tenantId, streamToken: STREAM_TOKEN, _finished: true, summary: id };
}

function makeMockStore({ listSize = 1 } = {}) {
  const ownerCall = makeCall("call_owner", BOOTSTRAP_TENANT_ID);
  const foreignCall = makeCall("call_foreign", FOREIGN);
  const calls = [ownerCall, foreignCall];
  const bulk = (prefix) => Array.from({ length: listSize }, (_item, i) => ({ id: `${prefix}${i}` }));
  const auszugVon = (tenantId, { hoechstens } = {}) => ({
    calls: calls.filter((call) => call.tenantId === tenantId).slice(0, hoechstens),
    actionItems: bulk(`ai-${tenantId}-`),
    notifications: bulk(`n-${tenantId}-`),
  });
  return mitAboGelesen({
    load: () => ({
      calls,
      actionItems: bulk("ai"),
      notifications: bulk("n"),
      numbers: [
        { tenantId: BOOTSTRAP_TENANT_ID, e164: "+4915200000001", status: NUMBER_STATUS.ACTIVE },
      ],
    }),
    nummernbildVon: async (tenantId) => ({
      numbers: [{ tenantId: BOOTSTRAP_TENANT_ID, e164: "+4915200000001", status: NUMBER_STATUS.ACTIVE }].filter(
        (nummer) => nummer.tenantId === tenantId,
      ),
      provisioningJobs: [],
    }),
    gebuchteSprachminuten: async () => 0,
    zusatzminuten: async () => 0,
    tenantContext: () => ({ settings: { greeting: "hi" }, ownerName: "Jonas" }),
    kundeOderRueckfall: async () => kundeAttrappe({ settings: { greeting: "hi" }, ownerName: "Jonas" }),
    kunde: async () => kundeAttrappe({ ownerName: "Jonas", privateNumber: PRIVATE_NUMMER }),
    tenantSubscription: () => ({
      planSlug: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      periodCreditRevoked: false,
    }),
    exportTenantData: (tenantId) => auszugVon(tenantId),
    exportTenantDataGelesen: (tenantId) => auszugVon(tenantId),
    anrufeFuerAnsicht: (tenantId, optionen) => auszugVon(tenantId, optionen),
    zaehleAnrufeSeit: () => 0,
    usageOf: () => ({ inputTokens: 5, outputTokens: 7, costCents: 200, costMicroCentsRem: 999, calls: 3 }),
    tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 200, remainingCents: 800 }),
    reservationOf: () => MOCK_RESERVATION_CENTS,
    getCall: (id) => calls.find((call) => call.id === id),
    anrufFuerAnsicht: async (id) => calls.find((call) => call.id === id) ?? null,
    getCalendar: () => [
      { end: FUTURE, title: "future" },
      { end: PAST, title: "past" },
    ],
  });
}

function makeConfig(overrides = {}) {
  return withConfigNamespaces({
    llmModel: "claude-haiku-4-5",
    voiceEngine: "budget",
    platformSpendCapCents: 800,
    ...overrides,
  });
}

function makeTenant() {
  const resolve = (req) => req.headers["x-test-tenant"] || BOOTSTRAP_TENANT_ID;
  return {
    requestTenant: resolve,
    requireTenant: (req, res) => {
      if (req.headers["x-test-reject"]) {
        res.status(HTTP_FORBIDDEN).json({ error: "tenant" });
        return null;
      }
      return resolve(req);
    },
    tenantOwnsCall: (call, tenant) => call.tenantId === tenant,
  };
}

async function mount(store, config) {
  const audits = [];
  const app = express();
  app.use(express.json());
  app.use(makeReadRoutes({ store, config, audit: (...args) => audits.push(args), tenant: makeTenant() }));
  const server = await new Promise((resolveListening) => {
    const httpServer = app.listen(0, () => resolveListening(httpServer));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, audits, stop: () => new Promise((resolveClose) => server.close(resolveClose)) };
}

function assertNoStreamToken(body, where) {
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(STREAM_TOKEN), `${where}: leakt den streamToken-Wert`);
  assert.ok(!serialized.includes("streamToken"), `${where}: leakt das Feld streamToken`);
  assert.ok(!serialized.includes("_finished"), `${where}: leakt das interne Feld _finished`);
}

let srv;
before(async () => {
  srv = await mount(makeMockStore(), makeConfig());
});
after(() => srv?.stop());
beforeEach(() => {
  srv.audits.length = 0;
});

async function liesZustand() {
  const res = await abrufMitFrist(`${srv.base}/api/state`);
  assert.equal(res.status, HTTP_OK);
  return res.json();
}

test("GET /api/state zeigt nur die eigenen Anrufe, ohne streamToken und ohne interne Felder", async () => {
  const { calls } = await liesZustand();
  assert.deepEqual(calls, [{ id: "call_owner", tenantId: BOOTSTRAP_TENANT_ID, summary: "call_owner" }]);
});

test("GET /api/state zeigt die Einstellungen des Kunden", async () => {
  const { settings } = await liesZustand();
  assert.deepEqual(settings, { greeting: "hi" });
});

test("GET /api/state zeigt den Verbrauch ohne unsere Kosten, ohne Tarif ist der Anteil leer", async () => {
  const { usage } = await liesZustand();
  assert.deepEqual(usage, { inputTokens: 5, outputTokens: 7, calls: 3, callsThisMonth: 0, planUsagePercent: null });
});

test("GET /api/state zeigt nur künftige Termine", async () => {
  const { calendar } = await liesZustand();
  assert.deepEqual(calendar, [{ end: FUTURE, title: "future" }]);
});

test("GET /api/state nennt Nummer, Besitzer, Modell und Stimme des Agenten, nie die private Nummer des Kunden", async () => {
  const body = await liesZustand();
  assert.deepEqual(body.agent, {
    number: "+4915200000001",
    numberStatus: "active",
    numberStatusText: "",
    owner: "Jonas",
    model: "claude-haiku-4-5",
    voiceEngine: "budget",
  });
  assert.ok(!JSON.stringify(body).includes(PRIVATE_NUMMER), "die private Nummer steht in der Antwort");
});

test("GET /api/state zeigt höchstens 50 Aufgaben und 10 Benachrichtigungen", async (t) => {
  const voll = await mount(makeMockStore({ listSize: 70 }), makeConfig());
  t.after(() => voll.stop());
  const { actionItems, notifications } = await (await abrufMitFrist(`${voll.base}/api/state`)).json();
  assert.deepEqual([actionItems.length, notifications.length], [50, 10]);
});

test("GET /api/state (fremder Tenant): R3.2 Owner-PII geblockt + scoped + fail-closed-Nummer", async () => {
  const res = await abrufMitFrist(`${srv.base}/api/state`, { headers: { "x-test-tenant": FOREIGN } });
  assert.equal(res.status, HTTP_OK);
  const body = await res.json();

  assert.ok(!("ownerNumber" in body.agent), "ownerNumber-Feld ist entfernt (P4)");
  assert.equal(body.calls.length, 1);
  assert.equal(body.calls[0].id, "call_foreign");
  assert.equal(body.agent.number, "");
  assert.equal(body.agent.numberStatus, "none");
  assertNoStreamToken(body, "/api/state(scoped)");
});

test("GET /api/calls/:id: fehlender Call -> 404", async () => {
  const res = await abrufMitFrist(`${srv.base}/api/calls/does_not_exist`);
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.deepEqual(await res.json(), { error: "not_found" });
});

test("GET /api/calls/:id: fremder Call -> 404 (kein Existenz-Leck, NICHT 403)", async () => {
  const res = await abrufMitFrist(`${srv.base}/api/calls/call_foreign`, {
    headers: { "x-test-tenant": BOOTSTRAP_TENANT_ID },
  });
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.deepEqual(await res.json(), { error: "not_found" });
});

test("GET /api/tenant-data/export: Owner-Export, Calls gestrippt (R3.1) + audit", async () => {
  const res = await abrufMitFrist(`${srv.base}/api/tenant-data/export`);
  assert.equal(res.status, HTTP_OK);
  const body = await res.json();
  assert.ok(body.calls.some((call) => call.id === "call_owner"));
  assertNoStreamToken(body, "/api/tenant-data/export");
  assert.equal(body.privateNumber, PRIVATE_NUMMER, "die Auskunft nennt die eigene Nummer ungekürzt");
  assert.ok(Array.isArray(body.actionItems));
  assert.ok(Array.isArray(body.notifications));
  assert.equal(srv.audits.length, 1);
  assert.equal(srv.audits[0][0], "data_export");
});

test("GET /api/tenant-data/export: requireTenant REJECT -> 403, kein Export, kein audit", async () => {
  const res = await abrufMitFrist(`${srv.base}/api/tenant-data/export`, {
    headers: { "x-test-reject": "1" },
  });
  assert.equal(res.status, HTTP_FORBIDDEN);
  assert.equal(srv.audits.length, 0);
});

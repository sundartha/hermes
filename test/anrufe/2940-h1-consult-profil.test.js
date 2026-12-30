import { before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, seedState, seedCall } from "../helpers.js";
import {
  BOOTSTRAP_TENANT_ID,
  makePgStoreMitSperre,
  oeffneFassadeAufTestdatenbank,
  testdatenbankAlsRolleOhneSuperuser,
  starteHermesAufTestdatenbank,
} from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const MANDANT = "kunde";
const ENV = {
  ...vorspannMandantenUmgebung([MANDANT]),
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
};

const KOPF = { "x-internal-identity": "alice", "x-internal-tenant": MANDANT };

const seedMit = (profil) =>
  seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" },
      { id: MANDANT, status: "active", ownerName: "Kunde" },
    ],
    calls: [seedCall({ id: "call_h1", tenantId: MANDANT, status: "completed", endedAt: new Date().toISOString() })],
    profiles: { [MANDANT]: profil },
  });

async function mitServer(seed, run) {
  const srv = await starteHermesAufTestdatenbank({ env: ENV, seed });
  try {
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

const antworten = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls/call_h1/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...KOPF },
    body: JSON.stringify({ event_id: "c0", answers: ["a"], status: "working" }),
  });

test("2940-H1-1: ohne Rueckfrage-Freigabe antwortet die Abfrage mit 404 not found", async () => {
  await mitServer(seedMit({ allowConsult: false }), async (srv) => {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/call_h1/consult`, { headers: KOPF });
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "not_found" });
  });
});

test("2940-H1-2: mit Rueckfrage-Freigabe liefert die Abfrage das Ende-Ereignis mit 200", async () => {
  await mitServer(seedMit({ allowConsult: true }), async (srv) => {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/call_h1/consult`, { headers: KOPF });
    assert.equal(res.status, HTTP_OK);
    const ereignis = await res.json();
    assert.equal(ereignis.event, "done");
  });
});

test("2940-H1-3: ohne Rueckfrage-Freigabe weist die Antwort-Route mit 403 ab", async () => {
  await mitServer(seedMit({ allowConsult: false }), async (srv) => {
    await abrufMitFrist(`${srv.localUrl}/api/calls/call_h1/cancel`, { method: "POST", headers: KOPF });
    const res = await antworten(srv);
    assert.equal(res.status, HTTP_FORBIDDEN);
    assert.deepEqual(await res.json(), { error: "consult_not_enabled" });
  });
});

const TENANT = "T";
let makeCallRoutes;
let speicher;

before(async () => {
  schalteNebenkanaeleAb();
  const { config } = await import("../../src/config.ts");
  config.tenancy.consultEnabled = true;
  config.tenancy.assistantContextEnabled = true;
  ({ speicher } = await oeffneFassadeAufTestdatenbank());
  ({ makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts"));
});

async function mitKundenLeser(tenantId, kundeOderRueckfall, run) {
  const call = seedCall({ id: "call_h1", tenantId, status: "active" });
  const store = {
    ...speicher,
    getCall: () => call,
    leseCall: async () => call,
    kundeOderRueckfall,
  };
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store,
      leitungsplaetze: speicher.makeLeitungsplaetze(),
      config: withConfigNamespaces({}),
      audit: () => {},
      outboundGates: [],
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      originateElevenLabsCall: async () => {},
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => tenantId, requireTenant: () => tenantId, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const original = console.error;
  const fehlerzeilen = [];
  console.error = (...teile) => fehlerzeilen.push(teile.join(" "));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, fehlerzeilen);
  } finally {
    console.error = original;
    await new Promise((resolve) => server.close(resolve));
  }
}

const KUNDE_LESEN = /^\s*SELECT\b[\s\S]*\bprivate_number\b/i;
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";

async function kundeMitFreigabeNichtLesbar() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const kaputt = { an: false };
  const client = {
    query: async (text, werte) => {
      if (kaputt.an && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
      return db.query(text, werte);
    },
    exec: (sql) => db.exec(sql),
  };
  const datenbank = makePgStoreMitSperre({ withClient: (fn) => fn(client) });
  await datenbank.init();
  await db.query(`INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $2, 'DE')`, [TENANT, "sub-h1"]);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [TENANT]);
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [TENANT, { allowConsult: true }]);
  kaputt.an = true;
  return datenbank;
}

test("2940-H1-4: ist der Kunde nicht lesbar, bleibt die Rueckfrage trotz Freigabe verwehrt, beide Routen antworten und der Lesefehler steht im Log", async () => {
  const datenbank = await kundeMitFreigabeNichtLesbar();
  await mitKundenLeser(TENANT, datenbank.kundeOderRueckfall, async (basis, fehlerzeilen) => {
    const abfrage = await abrufMitFrist(`${basis}/api/calls/call_h1/consult`);
    assert.equal(abfrage.status, HTTP_NOT_FOUND);
    assert.deepEqual(await abfrage.json(), { error: "not_found" });
    const antwort = await abrufMitFrist(`${basis}/api/calls/call_h1/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: "c0", answers: ["a"] }),
    });
    assert.equal(antwort.status, HTTP_FORBIDDEN);
    assert.deepEqual(await antwort.json(), { error: "consult_not_enabled" });
    assert.ok(fehlerzeilen.some((zeile) => zeile.includes(KUNDE_LESEN_LOG)), fehlerzeilen.join(" | "));
  });
});

test("2940-H1-5: liefert die Lesung des Kunden ihr Ergebnis erst spaeter, gilt die Freigabe darin und die Abfrage antwortet mit 200", async () => {
  const kundeMitFreigabe = async () => ({ profile: { allowConsult: true } });
  await mitKundenLeser(TENANT, kundeMitFreigabe, async (basis) => {
    const res = await abrufMitFrist(`${basis}/api/calls/call_h1/consult`);
    assert.equal(res.status, HTTP_OK);
    assert.deepEqual(await res.json(), {});
  });
});

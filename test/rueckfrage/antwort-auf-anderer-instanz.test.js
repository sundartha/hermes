import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

import { config } from "../../src/config.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

config.tenancy.consultEnabled = true;
config.tenancy.assistantContextEnabled = true;

const KUNDE = "t_antwort_instanz_kunde";
const ZIEL = "+4915112349977";
const ABSENDER = "+4930555000330";
const FRAGE = "Passt Donnerstag?";
const ANTWORT = "Ja, Donnerstag passt";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function anrufMitOffenerRueckfrage() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.emitConsult(call.id, [FRAGE]);
  const { consults } = await zeile(db, call.id);
  return { db, b, call, eventId: consults[0].id };
}

async function zeile(db, id) {
  await setzeKontext(db);
  return (await db.query("SELECT status, consults, context FROM call WHERE id = $1", [id])).rows[0];
}

function routen(store) {
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      store: Object.assign(Object.create(store), {
        resolveProfile: () => ({ allowConsult: true }),
        kundeOderRueckfall: async (tenantId) => ({ ...(await store.kundeOderRueckfall(tenantId)), profile: { allowConsult: true } }),
      }),
      config,
      audit: () => {},
      terminateAndBillCall: async ({ persistEnd }) => {
        await persistEnd();
      },
      hangUpAction: () => async () => {},
      billThunk: () => async () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: () => KUNDE,
        requireTenant: () => KUNDE,
        tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
      },
      internalIdentity: () => "intern",
      OWNER_ID: "owner",
    }),
  );
  return app;
}

async function beantworte(store, { callId, eventId }) {
  const app = routen(store);
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${callId}/consult/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_id: eventId, status: "final", answers: [ANTWORT] }),
    });
    return { status: antwort.status, text: await antwort.text() };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Rueckfrage-Antwort: Instanz B nimmt die Antwort auf die Rueckfrage eines Anrufs von Instanz A desselben Mandanten an und schreibt sie auf die Zeile", async () => {
  const { db, b, call, eventId } = await anrufMitOffenerRueckfrage();
  const antwort = await beantworte(b, { callId: call.id, eventId });
  assert.equal(antwort.status, HTTP_OK, `consult/answer auf Instanz B findet den Anruf von Instanz A ueber die Datenbank (heute 404): ${antwort.text}`);
  assert.equal(JSON.parse(antwort.text).accepted, true);
  const danach = await zeile(db, call.id);
  const [rueckfrage] = danach.consults;
  assert.equal(rueckfrage.id, eventId);
  assert.equal(rueckfrage.status, "answered", "die Antwort von B steht auf der Zeile, die Rueckfrage ist beantwortet");
  assert.ok(danach.context.key_facts.includes(ANTWORT), JSON.stringify(danach.context));
});

test("Rueckfrage-Antwort: kann Instanz B den Anruf nicht aus der Datenbank lesen, antwortet sie 500 statt 404 und die Zeile bleibt unveraendert", async (t) => {
  const { db, b, call, eventId } = await anrufMitOffenerRueckfrage();
  const vorher = await zeile(db, call.id);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), lesenDesAnrufs(call.id));
  const log = mock.method(console, "error", () => {});
  let antwort;
  try {
    antwort = await beantworte(b, { callId: call.id, eventId });
  } finally {
    log.mock.restore();
    await stoerung.beheben();
  }
  assert.equal(antwort.status, HTTP_SERVER_ERROR, `ein Lesefehler beim Beantworten ist nie "nicht gefunden": ${antwort.status}`);
  assert.deepEqual(await zeile(db, call.id), vorher);
});

import assert from "node:assert/strict";
import http from "node:http";
import { before, test } from "node:test";
import express from "express";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.IN_CALL_CONSULT_ENABLED = "true";

const { config } = await import("../../src/config.ts");
const { KOSTENPROFIL } = await import("../../src/begriffe/kostenarten.ts");
const { EL_CALL_BINDING_SIP_HEADER } = await import("../../src/elevenlabs/inbound-sip-uri.ts");
const { makeElevenLabsWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs.ts");
const { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } = await import("../../src/begriffe/anrufe.ts");
const { makeElevenLabsInitWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs-init.ts");
const { EXA_SCHLUESSEL_BEISPIEL, H7C2B4B2_WERKZEUG_TOKEN, H7C2B4B2_TOKEN_EINES_ANDEREN_MANDANTEN, H7C2B4B2_BINDUNGS_TOKEN, H7C2B4B2_FREMDER_BINDUNGS_TOKEN, H7C2B4B2_ERFUNDENES_TOKEN } = await import("../gemeinsam/erfundene-geheimnisse.js");
const { andereInstanzSchreibtZuerst, lesenDesAnrufs } = await import("../gemeinsam/datenbank-stoerung.js");
const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
const { EL_INBOUND_ACCESS_BOOT_ENV } = await import("../helpers.js");
const { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgStoreMitSperre, makePgTestStore, oeffneFassadeAufTestdatenbank, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const TOOL_TOKEN = H7C2B4B2_WERKZEUG_TOKEN;
const AGENT_ID = "agent_h7c2b4b2";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const FREMD = "t_h7c2b4b2_fremd";
const KONVERSATION = "conv_h7c2b4b2_kunde";
const KONVERSATION_FREMD = "conv_h7c2b4b2_fremd";
const TOKEN_EINES_ANDEREN_MANDANTEN = H7C2B4B2_TOKEN_EINES_ANDEREN_MANDANTEN;
const BINDUNGS_TOKEN = H7C2B4B2_BINDUNGS_TOKEN;
const FREMDER_BINDUNGS_TOKEN = H7C2B4B2_FREMDER_BINDUNGS_TOKEN;
const NEUE_KONVERSATION = "conv_h7c2b4b2_neu";
const ABSENDER = "+4930555000330";
const ZIEL = "+4915112349941";
const SUCHANFRAGE_MIT_ZIFFERN = "opening hours 12345678 Grove Street";
const WEGE = Object.freeze({
  consult: { pfad: "/webhooks/elevenlabs/consult", koerper: { question: "Passt Donnerstag?" } },
  lookup: { pfad: "/webhooks/elevenlabs/lookup", koerper: { query: SUCHANFRAGE_MIT_ZIFFERN } },
});

config.voice.elevenLabsToolToken = TOOL_TOKEN;
config.research.exaApiKey = EXA_SCHLUESSEL_BEISPIEL;
config.voice.elevenLabsInbound.initWebhookToken = INIT_TOKEN;
config.voice.elevenLabsOutbound.agentId = AGENT_ID;

before(async () => {
  await oeffneFassadeAufTestdatenbank();
});

const profilFreigegeben = (store) =>
  Object.assign(Object.create(store), {
    resolveProfile: () => ({ allowConsult: true }),
  });

async function zweiInstanzen() {
  const { store: b, runner } = await makePgTestStore();
  const a = makePgStore(runner);
  await a.init();
  await legeMandantAn(b, FREMD);
  return { a, b, runner };
}

async function instanzOhneSuperuser() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = makePgStoreMitSperre({ withClient: (fn) => fn(db) });
  await store.init();
  return { store, sql: (text) => db.query(text) };
}

async function legeAnrufAn(store, { tenantId, konversation, ueber = {} }) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId, provider: "telnyx" });
  Object.assign(call, { elevenlabsConversationId: konversation, ...ueber });
  await store.persistCall(call.id);
  return call;
}

function mitAusfall(runner) {
  const schalter = { aus: false };
  return {
    schalter,
    runner: { withClient: (fn) => (schalter.aus ? Promise.reject(new Error("Datenbank weg")) : runner.withClient(fn)) },
  };
}

const wartenderElAnruf = { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, answeredAt: "2026-07-04T10:00:05.000Z" };

async function mitServer(router, lauf) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  try {
    return await lauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

function werkzeugRouter(store, beobachter) {
  return makeElevenLabsWebhookRoutes({
    store: profilFreigegeben(store),
    config,
    onConsultRaised: async (anfrage) => {
      beobachter.push(anfrage.callId);
      return { kind: "answered", facts: ["Ja, passt."] };
    },
    auditFor: () => () => {},
  });
}

function initRouter(store) {
  return makeElevenLabsInitWebhookRoutes({
    store,
    config,
    bridges: { clearDeadlines: () => {} },
    outboundInitInhalt: () => ({ marke: "h7c2b4b2-antwort" }),
    vorspannText: () => "",
  });
}

const werkzeugRuf = (url, weg, extra = {}) =>
  abrufMitFrist(`${url}${WEGE[weg].pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: KONVERSATION, ...WEGE[weg].koerper, ...extra }),
  });

const initRuf = (url, token) =>
  abrufMitFrist(`${url}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: NEUE_KONVERSATION,
      called_number: ABSENDER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token },
    }),
  });

async function konversationInDatenbank(runner, id) {
  return runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    const { rows } = await client.query("SELECT elevenlabs_conversation_id FROM call WHERE id = $1", [id]);
    return rows[0].elevenlabs_conversation_id;
  });
}

test("H7c2b4b2-1: Consult auf Instanz B findet einen laufenden Anruf, den A nach dem Start von B angelegt hat, und die Frage geht durch", async () => {
  const { a, b } = await zweiInstanzen();
  const call = await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
  const gefragt = [];
  await mitServer(werkzeugRouter(b, gefragt), async (url) => {
    const antwort = await werkzeugRuf(url, "consult");
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).status, "answered");
  });
  assert.deepEqual(gefragt, [call.id]);
});

test("H7c2b4b2-2: Lookup auf Instanz B findet einen laufenden Anruf von A und beantwortet die Suche", async () => {
  const { a, b } = await zweiInstanzen();
  await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
  await mitServer(werkzeugRouter(b, []), async (url) => {
    const antwort = await werkzeugRuf(url, "lookup");
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).status, "declined");
  });
});

test("H7c2b4b2-3: Init auf Instanz B bindet die Konversation an einen wartenden Anruf von A und schreibt sie in die Datenbank", async () => {
  const { a, b, runner } = await zweiInstanzen();
  const call = await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: null, ueber: { ...wartenderElAnruf, streamToken: BINDUNGS_TOKEN } });
  await mitServer(initRouter(b), async (url) => {
    const antwort = await initRuf(url, BINDUNGS_TOKEN);
    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(await antwort.json(), { type: "conversation_initiation_client_data", marke: "h7c2b4b2-antwort" });
  });
  assert.equal(await konversationInDatenbank(runner, call.id), NEUE_KONVERSATION);
});

test("H7c2b4b2-4: Consult und Lookup mit dem Mandanten-Token eines anderen Mandanten werden abgelehnt, die Frage geht nicht durch", async () => {
  const { a, b } = await zweiInstanzen();
  await legeAnrufAn(a, { tenantId: FREMD, konversation: KONVERSATION_FREMD });
  const gefragt = [];
  await mitServer(werkzeugRouter(b, gefragt), async (url) => {
    for (const weg of ["consult", "lookup"]) {
      const antwort = await werkzeugRuf(url, weg, { conversation_id: KONVERSATION_FREMD, tenant_token: TOKEN_EINES_ANDEREN_MANDANTEN });
      assert.equal(antwort.status, HTTP_NOT_FOUND, weg);
    }
    const ohneToken = await werkzeugRuf(url, "consult", { conversation_id: KONVERSATION_FREMD });
    assert.equal(ohneToken.status, HTTP_OK);
  });
  assert.equal(gefragt.length, 1);
});

test("H7c2b4b2-5: Consult, Lookup und Init finden keinen beendeten und keinen unbekannten Anruf", async () => {
  const { a, b } = await zweiInstanzen();
  const beendet = await legeAnrufAn(a, {
    tenantId: BOOTSTRAP_TENANT_ID,
    konversation: KONVERSATION,
    ueber: { ...wartenderElAnruf, streamToken: BINDUNGS_TOKEN, status: "completed", endedAt: "2026-07-04T10:01:00.000Z" },
  });
  await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: null, ueber: { ...wartenderElAnruf, streamToken: FREMDER_BINDUNGS_TOKEN } });
  const gefragt = [];
  await mitServer(werkzeugRouter(b, gefragt), async (url) => {
    for (const weg of ["consult", "lookup"]) assert.equal((await werkzeugRuf(url, weg)).status, HTTP_NOT_FOUND, weg);
  });
  await mitServer(initRouter(b), async (url) => {
    assert.equal((await initRuf(url, BINDUNGS_TOKEN)).status, HTTP_NOT_FOUND);
    assert.equal((await initRuf(url, H7C2B4B2_ERFUNDENES_TOKEN)).status, HTTP_NOT_FOUND);
  });
  assert.deepEqual(gefragt, []);
  assert.equal(beendet.status, "completed");
});

test("H7c2b4b2-6: Ist die Datenbank nicht lesbar, antworten Consult, Lookup und Init mit 500, nie mit 404, und es geht nichts durch", async (t) => {
  t.mock.method(console, "error", () => {});
  const { runner } = await zweiInstanzen();
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  ausfall.schalter.aus = true;
  const gefragt = [];
  await mitServer(werkzeugRouter(b, gefragt), async (url) => {
    for (const weg of ["consult", "lookup"]) {
      const antwort = await werkzeugRuf(url, weg);
      assert.equal(antwort.status, HTTP_SERVER_ERROR, weg);
      assert.deepEqual(await antwort.json(), { error: "intern" });
    }
  });
  await mitServer(initRouter(b), async (url) => {
    const antwort = await initRuf(url, BINDUNGS_TOKEN);
    assert.equal(antwort.status, HTTP_SERVER_ERROR);
    assert.deepEqual(await antwort.json(), { error: "intern" });
  });
  assert.deepEqual(gefragt, []);
});

test("H7c2b4b2-7: Consult findet einen laufenden Anruf, den B selbst angelegt und gespeichert hat, aber keinen beendeten eigenen", async () => {
  const { b } = await zweiInstanzen();
  const laufend = await legeAnrufAn(b, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
  await legeAnrufAn(b, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION_FREMD, ueber: { status: "completed" } });
  const gefragt = [];
  await mitServer(werkzeugRouter(b, gefragt), async (url) => {
    assert.equal((await werkzeugRuf(url, "consult")).status, HTTP_OK);
    assert.equal((await werkzeugRuf(url, "consult", { conversation_id: KONVERSATION_FREMD })).status, HTTP_NOT_FOUND);
  });
  assert.deepEqual(gefragt, [laufend.id]);
});

test("H7c2b4b2-8: aktiveAnrufeAlle liefert die laufenden Anrufe aller Mandanten je einmal, auch einen eigenen schon gespeicherten, und keinen beendeten", async () => {
  const { a, b } = await zweiInstanzen();
  const eigen = await legeAnrufAn(b, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
  const fremdA = await legeAnrufAn(a, { tenantId: FREMD, konversation: KONVERSATION_FREMD });
  const kundeA = await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: NEUE_KONVERSATION });
  await legeAnrufAn(a, { tenantId: FREMD, konversation: null, ueber: { status: "completed", endedAt: "2026-07-04T10:01:00.000Z" } });
  const ids = (await b.aktiveAnrufeAlle()).map((call) => call.id).sort();
  assert.deepEqual(ids, [eigen.id, fremdA.id, kundeA.id].sort());
});

async function mitExaZaehler(lauf) {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(req.url);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: "Oeffnungszeiten", url: "https://x.invalid", highlights: ["Taeglich geoeffnet."] }] }));
    });
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = config.research.exaApiBase;
  config.research.exaApiBase = `http://127.0.0.1:${server.address().port}`;
  try {
    return await lauf(anfragen);
  } finally {
    config.research.exaApiBase = vorher;
    await new Promise((fertig) => server.close(fertig));
  }
}

test("H7c2b4b2-11 (#8549): wechseln die Lookups eines Anrufs zwischen Instanz B und A, werden alle vier beantwortet und Exa genau 4-mal gerufen", async () => {
  const { a, b } = await zweiInstanzen();
  await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
  await mitExaZaehler(async (anfragen) => {
    await mitServer(werkzeugRouter(b, []), async (urlB) => {
      await mitServer(werkzeugRouter(a, []), async (urlA) => {
        const antworten = [];
        for (const [i, url] of [urlB, urlB, urlA, urlB].entries()) {
          const antwort = await werkzeugRuf(url, "lookup", { query: `opening hours Grove Street ${"abcd"[i]}` });
          assert.equal(antwort.status, HTTP_OK);
          antworten.push((await antwort.json()).status);
        }
        assert.deepEqual(antworten, ["ok", "ok", "ok", "ok"]);
      });
    });
    assert.equal(anfragen.length, 4);
  });
});

function nurImSpeicher(store, ueber) {
  const call = store.createCall({
    direction: "outbound",
    from: ABSENDER,
    to: ZIEL,
    goal: "Test",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
  });
  return Object.assign(call, { status: "active", ...wartenderElAnruf, streamToken: BINDUNGS_TOKEN, ...ueber });
}

test("H7c2b4b2-13: ein Anruf, den Instanz B beendet hat, wird auf A bei Consult, Lookup und Init mit 404 kein_laufender_anruf abgelehnt", async () => {
  const { a, b } = await zweiInstanzen();
  const call = await legeAnrufAn(a, {
    tenantId: BOOTSTRAP_TENANT_ID,
    konversation: KONVERSATION,
    ueber: { ...wartenderElAnruf, streamToken: BINDUNGS_TOKEN },
  });
  assert.equal((await b.attachActiveCall(call.id)).id, call.id);
  await b.endCallRecord(call.id);
  assert.equal(a.anrufHierBewacht(call.id), true);
  const gefragt = [];
  await mitExaZaehler(async (anfragen) => {
    await mitServer(werkzeugRouter(a, gefragt), async (url) => {
      for (const weg of ["consult", "lookup"]) {
        const antwort = await werkzeugRuf(url, weg);
        assert.equal(antwort.status, HTTP_NOT_FOUND, weg);
        assert.equal((await antwort.json()).error, "kein_laufender_anruf", weg);
      }
    });
    assert.deepEqual(anfragen, []);
  });
  await mitServer(initRouter(a), async (url) => {
    assert.equal((await initRuf(url, BINDUNGS_TOKEN)).status, HTTP_NOT_FOUND);
  });
  assert.deepEqual(gefragt, []);
});

test("H7c2b4b2-14: ein eigener Anruf ohne Datenbankzeile wird bei Consult mit 404 abgelehnt und fehlt in aktiveAnrufeAlle, ein beendeter ebenso", async () => {
  const { a, runner } = await zweiInstanzen();
  const call = nurImSpeicher(a, { elevenlabsConversationId: KONVERSATION });
  const beendet = nurImSpeicher(a, { elevenlabsConversationId: KONVERSATION_FREMD, status: "completed" });
  await a.schreibvorgaengeAbwarten();
  await runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("DELETE FROM call WHERE id = ANY($1)", [[call.id, beendet.id]]);
  });
  assert.deepEqual(await a.aktiveAnrufeAlle(), []);
  const gefragt = [];
  await mitServer(werkzeugRouter(a, gefragt), async (url) => {
    assert.equal((await werkzeugRuf(url, "consult")).status, HTTP_NOT_FOUND);
  });
  assert.deepEqual(gefragt, []);
});

async function antwortVon(anfrage) {
  const antwort = await anfrage;
  return { status: antwort.status, rumpf: await antwort.json() };
}

const KEIN_LAUFENDER_ANRUF = { status: HTTP_NOT_FOUND, rumpf: { error: "kein_laufender_anruf" } };

for (const { fall, schreibt } of [
  { fall: "Beendet ein anderer Server den Anruf", schreibt: (id) => `UPDATE call SET status = 'completed', ended_at = '2026-07-04T10:01:00.000Z' WHERE id = '${id}'` },
  { fall: "Löscht ein anderer Server den Anruf", schreibt: (id) => `DELETE FROM call WHERE id = '${id}'` },
])
  test(`${fall}, während Hermes ihn liest, antworten Consult, Lookup und Init mit 404 und keine Frage geht durch`, async (t) => {
    const { store, sql } = await instanzOhneSuperuser();
    const consult = await legeAnrufAn(store, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION });
    const lookup = await legeAnrufAn(store, { tenantId: BOOTSTRAP_TENANT_ID, konversation: KONVERSATION_FREMD });
    const init = await legeAnrufAn(store, { tenantId: BOOTSTRAP_TENANT_ID, konversation: null, ueber: { ...wartenderElAnruf, streamToken: BINDUNGS_TOKEN } });
    const beimLesen = ({ id }) => andereInstanzSchreibtZuerst(t, sql, { ...lesenDesAnrufs(id), schreibt: schreibt(id) });
    const eingriffe = [await beimLesen(consult), await beimLesen(lookup), await beimLesen(init)];
    const gefragt = [];
    await mitServer(werkzeugRouter(store, gefragt), async (url) => {
      assert.deepEqual(await antwortVon(werkzeugRuf(url, "consult")), KEIN_LAUFENDER_ANRUF, "Consult");
      assert.deepEqual(await antwortVon(werkzeugRuf(url, "lookup", { conversation_id: KONVERSATION_FREMD })), KEIN_LAUFENDER_ANRUF, "Lookup");
    });
    await mitServer(initRouter(store), async (url) => {
      assert.deepEqual(await antwortVon(initRuf(url, BINDUNGS_TOKEN)), KEIN_LAUFENDER_ANRUF, "Init");
    });
    assert.deepEqual(gefragt, []);
    assert.deepEqual(await Promise.all(eingriffe.map((eingriff) => eingriff.treffer())), [1, 1, 1], "der andere Server schrieb je Anruf genau einmal, beim Lesen");
    for (const eingriff of eingriffe) await eingriff.beheben();
  });

test("Init bindet kein Gespräch an einen Anruf, den noch niemand angenommen hat", async () => {
  const { a, runner } = await zweiInstanzen();
  const klingelt = await legeAnrufAn(a, { tenantId: BOOTSTRAP_TENANT_ID, konversation: null, ueber: { ...wartenderElAnruf, answeredAt: null, streamToken: BINDUNGS_TOKEN } });
  await mitServer(initRouter(a), async (url) => {
    assert.equal((await initRuf(url, BINDUNGS_TOKEN)).status, HTTP_NOT_FOUND);
  });
  assert.equal(await konversationInDatenbank(runner, klingelt.id), null);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { test } from "node:test";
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
const { SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN, SCHLUESSELSUCHE_WERKZEUG_TOKEN } = await import(
  "../gemeinsam/erfundene-geheimnisse.js"
);
const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
const { EL_INBOUND_ACCESS_BOOT_ENV } = await import("../helpers.js");
const { legeMandantAn, makePgStore, makePgTestStore, nutzungAuffrischenVon } = await import("../pg-helpers.js");

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const WENIGE_KUNDEN = 10;
const VIELE_KUNDEN = 200;
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const AGENT_ID = "agent_schluesselsuche";
const ABSENDER = "+4930555000417";
const ZIEL = "+4915112349417";
const ANBIETER_KENNUNG = "v3:schluesselsuche-anbieter-kennung";
const KONVERSATION = "conv_schluesselsuche_gebunden";
const NEUE_KONVERSATION = "conv_schluesselsuche_neu";
const ANDERE_KONVERSATION = "conv_schluesselsuche_andere";
const NEUE_MIGRATION = "0054_anruf_schluessel_suche";
const KEIN_WARTENDER_ANRUF = "abgelehnt grund=kein_wartender_anruf";
const ABGEHOBEN = "2026-01-01T09:00:00.000Z";
const BEENDET = "2026-01-01T09:05:00.000Z";

config.voice.elevenLabsToolToken = SCHLUESSELSUCHE_WERKZEUG_TOKEN;
config.voice.elevenLabsInbound.initWebhookToken = INIT_TOKEN;
config.voice.elevenLabsOutbound.agentId = AGENT_ID;

const sha256 = (wert) => createHash("sha256").update(wert).digest("hex");
const kundeNr = (nr) => `t_schluesselsuche_${String(nr).padStart(3, "0")}`;
const ANRUF_KUNDE = kundeNr(7);

async function umgebungMitKunden(anzahl) {
  const { store: verwalter, runner, db } = await makePgTestStore();
  for (let nr = 0; nr < anzahl; nr += 1) await legeMandantAn(verwalter, kundeNr(nr));
  const anleger = makePgStore(runner);
  await anleger.init();
  return { anleger, runner, db };
}

async function mitschneidendeInstanz(runner) {
  const mitschnitt = [];
  const mitschneidend = {
    withClient: (fn) =>
      runner.withClient((client) =>
        fn({
          query: (text, werte) => {
            mitschnitt.push({ text, werte: werte ?? [] });
            return client.query(text, werte);
          },
          exec: (sql) => client.exec(sql),
        }),
      ),
  };
  const store = makePgStore(mitschneidend);
  await store.init();
  mitschnitt.length = 0;
  return { store, mitschnitt };
}

async function legeAnrufAn(store, ueber = {}) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: ANRUF_KUNDE, provider: "telnyx" });
  Object.assign(call, ueber);
  await store.persistCall(call.id);
  return call;
}

const wartenderElAnruf = () => ({
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  answeredAt: ABGEHOBEN,
  elevenlabsConversationId: null,
});

const gebundenerAnruf = () => ({ elevenlabsConversationId: KONVERSATION });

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

function initRouter(store) {
  return makeElevenLabsInitWebhookRoutes({
    store,
    config,
    bridges: { clearDeadlines: () => {} },
    outboundInitInhalt: (call) => ({ marke: call.id }),
    vorspannText: () => "",
  });
}

function werkzeugRouter(store, gefragt) {
  const freigegeben = Object.assign(Object.create(store), {
    resolveProfile: () => ({ allowConsult: true, allowLookup: true }),
    nutzungAuffrischen: (tenantId) => nutzungAuffrischenVon(store.load(), tenantId),
  });
  return makeElevenLabsWebhookRoutes({
    store: freigegeben,
    config,
    consultSlots: { withOpenSlot: async (_id, _mandant, run) => ({ granted: true, value: await run() }) },
    onConsultRaised: async (anfrage) => {
      gefragt.push(anfrage.callId);
      return { kind: "answered", facts: ["Ja, passt."] };
    },
    auditFor: () => () => {},
  });
}

const initRuf = (url, sipHeaders, konversation = NEUE_KONVERSATION) =>
  abrufMitFrist(`${url}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({ agent_id: AGENT_ID, conversation_id: konversation, called_number: ABSENDER, sip_headers: sipHeaders }),
  });

const initMitToken = (url, token, konversation) => initRuf(url, { [EL_CALL_BINDING_SIP_HEADER]: token }, konversation);

const consultRuf = (url, konversation = KONVERSATION) =>
  abrufMitFrist(`${url}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": SCHLUESSELSUCHE_WERKZEUG_TOKEN },
    body: JSON.stringify({ conversation_id: konversation, question: "Passt Donnerstag?" }),
  });

async function initAbfragenBei(anzahlKunden) {
  const { anleger, runner } = await umgebungMitKunden(anzahlKunden);
  const call = await legeAnrufAn(anleger, wartenderElAnruf());
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  await mitServer(initRouter(store), async (url) => {
    const antwort = await initMitToken(url, call.streamToken);
    assert.equal(antwort.status, HTTP_OK, `${anzahlKunden} Kunden`);
    assert.equal((await antwort.json()).marke, call.id, `${anzahlKunden} Kunden`);
  });
  await store.drainFlushes();
  return mitschnitt.length;
}

async function consultAbfragenBei(anzahlKunden) {
  const { anleger, runner } = await umgebungMitKunden(anzahlKunden);
  const call = await legeAnrufAn(anleger, gebundenerAnruf());
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  const gefragt = [];
  await mitServer(werkzeugRouter(store, gefragt), async (url) => {
    const antwort = await consultRuf(url);
    assert.equal(antwort.status, HTTP_OK, `${anzahlKunden} Kunden`);
    assert.equal((await antwort.json()).status, "answered", `${anzahlKunden} Kunden`);
  });
  await store.drainFlushes();
  assert.deepEqual(gefragt, [call.id], `${anzahlKunden} Kunden`);
  return mitschnitt.length;
}

const lesendeAbfragen = (mitschnitt) => mitschnitt.filter(({ text }) => /^\s*(WITH|SELECT)\b/i.test(text));
const klartextIn = (abfragen, wert) => abfragen.filter(({ werte }) => JSON.stringify(werte).includes(wert));
const schluesselAbfragenMit = (mitschnitt, hash) =>
  mitschnitt.filter(({ text, werte }) => text.includes("anruf_schluessel") && werte.includes(hash));

test("Init-Webhook: findet den wartenden Anruf bei 10 und bei 200 Kunden mit gleich vielen Datenbankabfragen", async () => {
  const bei10 = await initAbfragenBei(WENIGE_KUNDEN);
  const bei200 = await initAbfragenBei(VIELE_KUNDEN);
  assert.equal(bei200, bei10, "die Zahl der Abfragen haengt nicht von der Zahl der Kunden ab");
});

test("Consult-Webhook: findet den Anruf zur Konversationskennung bei 10 und bei 200 Kunden mit gleich vielen Datenbankabfragen", async () => {
  const bei10 = await consultAbfragenBei(WENIGE_KUNDEN);
  const bei200 = await consultAbfragenBei(VIELE_KUNDEN);
  assert.equal(bei200, bei10, "die Zahl der Abfragen haengt nicht von der Zahl der Kunden ab");
});

test("Init-Webhook: richtiges Token bindet genau den wartenden Anruf, falsches, leeres, fehlendes Token, beendeter und schon gebundener Anruf ergeben 404 kein_wartender_anruf", async (t) => {
  const protokoll = [];
  t.mock.method(console, "log", (...teile) => protokoll.push(teile.join(" ")));
  const { anleger, runner } = await umgebungMitKunden(WENIGE_KUNDEN);
  const anderer = await legeAnrufAn(anleger, wartenderElAnruf());
  const wartend = await legeAnrufAn(anleger, wartenderElAnruf());
  const beendet = await legeAnrufAn(anleger, { ...wartenderElAnruf(), status: "completed", endedAt: BEENDET });
  const { store } = await mitschneidendeInstanz(runner);
  await mitServer(initRouter(store), async (url) => {
    const richtig = await initMitToken(url, wartend.streamToken);
    assert.equal(richtig.status, HTTP_OK);
    assert.equal((await richtig.json()).marke, wartend.id);
    await store.drainFlushes();
    const abgelehnt = {
      falsch: await initMitToken(url, SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN),
      leer: await initMitToken(url, ""),
      fehlend: await initRuf(url, {}),
      beendet: await initMitToken(url, beendet.streamToken),
      schonGebunden: await initMitToken(url, wartend.streamToken, ANDERE_KONVERSATION),
    };
    for (const [fall, antwort] of Object.entries(abgelehnt)) assert.equal(antwort.status, HTTP_NOT_FOUND, fall);
  });
  assert.equal(protokoll.filter((zeile) => zeile.includes(KEIN_WARTENDER_ANRUF)).length, 5);
  assert.equal(protokoll.filter((zeile) => zeile.includes(KEIN_WARTENDER_ANRUF) && zeile.endsWith(` call=${wartend.id}`)).length, 1);
  assert.equal(protokoll.some((zeile) => zeile.includes(`call=${anderer.id}`)), false);
});

test("Init-Webhook: zeigt ein Schluesseleintrag auf einen Anruf mit anderem Token, wird der Anruf nicht gebunden", async () => {
  const { anleger, runner, db } = await umgebungMitKunden(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, wartenderElAnruf());
  await db.query(`UPDATE anruf_schluessel SET wert_hash = $1 WHERE call_id = $2 AND wert_hash = $3`, [
    sha256(SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN),
    call.id,
    sha256(call.streamToken),
  ]);
  const { store } = await mitschneidendeInstanz(runner);
  await mitServer(initRouter(store), async (url) => {
    assert.equal((await initMitToken(url, SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN)).status, HTTP_NOT_FOUND);
  });
});

test("Init-Webhook: die Suche schickt das Token nur als SHA-256 an die Datenbank, nie im Klartext", async () => {
  const { anleger, runner } = await umgebungMitKunden(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, wartenderElAnruf());
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  await mitServer(initRouter(store), async (url) => {
    assert.equal((await initMitToken(url, call.streamToken)).status, HTTP_OK);
  });
  assert.deepEqual(klartextIn(lesendeAbfragen(mitschnitt), call.streamToken), []);
  assert.ok(schluesselAbfragenMit(mitschnitt, sha256(call.streamToken)).length > 0, "gesucht wird ueber den Hash in anruf_schluessel");
});

test("Consult-Webhook: die Suche schickt die Konversationskennung nur als SHA-256 an die Datenbank, nie im Klartext", async () => {
  const { anleger, runner } = await umgebungMitKunden(WENIGE_KUNDEN);
  await legeAnrufAn(anleger, gebundenerAnruf());
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  await mitServer(werkzeugRouter(store, []), async (url) => {
    assert.equal((await consultRuf(url)).status, HTTP_OK);
  });
  assert.deepEqual(klartextIn(lesendeAbfragen(mitschnitt), KONVERSATION), []);
  assert.ok(schluesselAbfragenMit(mitschnitt, sha256(KONVERSATION)).length > 0, "gesucht wird ueber den Hash in anruf_schluessel");
});

test("Bestand: ein Anruf, der vor der neuen Migration angelegt wurde, wird danach ueber Token und Konversationskennung gefunden", async () => {
  const { anleger, runner, db } = await umgebungMitKunden(WENIGE_KUNDEN);
  const wartend = await legeAnrufAn(anleger, wartenderElAnruf());
  const gebunden = await legeAnrufAn(anleger, gebundenerAnruf());
  await db.query(`DELETE FROM anruf_schluessel WHERE call_id = ANY($1)`, [[wartend.id, gebunden.id]]);
  await db.query(`DELETE FROM schema_migrations WHERE name = $1`, [NEUE_MIGRATION]);
  await anleger.init();
  const { store } = await mitschneidendeInstanz(runner);
  await mitServer(initRouter(store), async (url) => {
    const antwort = await initMitToken(url, wartend.streamToken);
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).marke, wartend.id);
  });
  const gefragt = [];
  await mitServer(werkzeugRouter(store, gefragt), async (url) => {
    assert.equal((await consultRuf(url)).status, HTTP_OK);
  });
  assert.deepEqual(gefragt, [gebunden.id]);
});

test("Schluesseltabelle: haelt zu Token, Anbieter-Kennung, Konversationskennung und beiden Nummern nur deren SHA-256, keinen Klartext", async () => {
  const { anleger, db } = await umgebungMitKunden(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, { ...gebundenerAnruf(), twilioSid: ANBIETER_KENNUNG });
  const { rows } = await db.query(`SELECT art, wert_hash, tenant_id FROM anruf_schluessel WHERE call_id = $1`, [call.id]);
  const klartexte = [call.streamToken, ANBIETER_KENNUNG, KONVERSATION, ABSENDER, ZIEL];
  assert.deepEqual(rows.map((zeile) => zeile.wert_hash).sort(), klartexte.map(sha256).sort());
  const tabelle = JSON.stringify(rows);
  for (const klartext of klartexte) assert.equal(tabelle.includes(klartext), false, klartext);
});

test("Lesefehler der Schluesseltabelle: Init und Consult antworten 500, nie 404, auch fuer unbekannte Token und Kennungen", async (t) => {
  t.mock.method(console, "error", () => {});
  const { anleger, runner, db } = await umgebungMitKunden(WENIGE_KUNDEN);
  const wartend = await legeAnrufAn(anleger, wartenderElAnruf());
  await legeAnrufAn(anleger, gebundenerAnruf());
  const { store } = await mitschneidendeInstanz(runner);
  await db.exec("ALTER TABLE anruf_schluessel RENAME TO anruf_schluessel_versteckt");
  await mitServer(initRouter(store), async (url) => {
    for (const token of [wartend.streamToken, SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN]) {
      const antwort = await initMitToken(url, token);
      assert.equal(antwort.status, HTTP_SERVER_ERROR, token);
      assert.deepEqual(await antwort.json(), { error: "intern" }, token);
    }
  });
  const gefragt = [];
  await mitServer(werkzeugRouter(store, gefragt), async (url) => {
    for (const konversation of [KONVERSATION, ANDERE_KONVERSATION]) {
      const antwort = await consultRuf(url, konversation);
      assert.equal(antwort.status, HTTP_SERVER_ERROR, konversation);
      assert.deepEqual(await antwort.json(), { error: "intern" }, konversation);
    }
  });
  assert.deepEqual(gefragt, []);
});

import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const SECRET = WEB_SITZUNGS_GEHEIMNIS;
const SESSION_TTL_SECONDS = 3600;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const RETENTION_DAYS = 30;
const MARKER = "KANARIENVOGEL-4284-Gespraechsinhalt";
const ZIEL = "+4915112349921";
const VON = "+4930555000300";

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

const zeilen = (kennung) => [
  { role: "agent", text: `Guten Tag ${kennung}` },
  { role: "caller", text: `${MARKER} ${kennung}` },
  { role: "agent", text: `Danke ${kennung}` },
];

async function neueUmgebung(mandanten) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) =>
      fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const cookies = {};
  for (const kennung of mandanten) {
    const tenant = `t_sub-gv-${kennung}`;
    await accounts.upsertOnFirstLogin({ sub: `sub-gv-${kennung}`, email: `${kennung}@kunde.de` });
    await accounts.setStatus(tenant, "active");
    const { id } = await sessions.create({ sub: `sub-gv-${kennung}`, tenantId: tenant, ttlSeconds: SESSION_TTL_SECONDS });
    cookies[kennung] = cookieFor(id);
  }
  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false }),
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    store,
    cookies,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function mitUmgebung(mandanten, lauf) {
  const umgebung = await neueUmgebung(mandanten);
  try {
    await lauf(umgebung);
  } finally {
    await umgebung.close();
  }
}


async function laufenderAnruf(store, tenantId, beitraege = zeilen("a")) {
  const call = store.createCall({ direction: "outbound", from: VON, to: ZIEL, goal: "Test", tenantId });
  await store.persistCall(call.id);
  for (const { role, text } of beitraege) await store.addTranscript(call.id, role, text);
  await store.ensureTenant(tenantId);
  await store.save();
  return store.leseCall(call.id);
}

async function beendeterAnruf(store, tenantId, beitraege = zeilen("a")) {
  const call = store.createCall({ direction: "outbound", from: VON, to: ZIEL, goal: "Test", tenantId });
  await store.persistCall(call.id);
  for (const { role, text } of beitraege) await store.addTranscript(call.id, role, text);
  store.endCallRecord(call.id, "completed");
  const gespeichert = await store.leseCall(call.id);
  await store.setzeZusammenfassung(call.id, "Termin vereinbart.");
  await store.persistCall(call.id);
  await store.ensureTenant(tenantId);
  await store.save();
  return gespeichert;
}

async function stateVon(umgebung, kennung) {
  const res = await request("GET", `${umgebung.base}/api/self-service/state`, { cookie: umgebung.cookies[kennung] });
  assert.equal(res.status, HTTP_OK);
  return JSON.parse(res.body);
}

test("#8555 K5.1: der Kundenbereich liefert für einen beendeten Anruf keinen Gesprächsverlauf, die Zusammenfassung bleibt", async () => {
  await mitUmgebung(["a"], async (umgebung) => {
    const call = await beendeterAnruf(umgebung.store, "t_sub-gv-a");
    assert.equal(call.transcript.length, zeilen("a").length, "Voraussetzung: die Zeilen liegen noch im Speicher");
    const stand = await stateVon(umgebung, "a");
    const sichtbar = stand.calls.find((eintrag) => eintrag.id === call.id);
    assert.equal(sichtbar.status, "completed");
    assert.deepEqual(sichtbar.transcript ?? [], []);
    assert.doesNotMatch(JSON.stringify(stand), new RegExp(MARKER));
    assert.equal(sichtbar.summary, "Termin vereinbart.");
  });
});

test("#8555 K5.2: der Kundenbereich liefert für einen laufenden Anruf alle Beiträge in Originalreihenfolge mit Rolle, Text und Zeit", async () => {
  await mitUmgebung(["a"], async (umgebung) => {
    const call = await laufenderAnruf(umgebung.store, "t_sub-gv-a");
    const sichtbar = (await stateVon(umgebung, "a")).calls.find((eintrag) => eintrag.id === call.id);
    assert.equal(sichtbar.status, "active");
    assert.deepEqual(
      sichtbar.transcript.map(({ role, text }) => ({ role, text })),
      zeilen("a"),
    );
    for (const beitrag of sichtbar.transcript) assert.match(beitrag.at, /^\d{4}-\d{2}-\d{2}T/);
  });
});

test("Kriterium 4: Mandanten sehen nur den eigenen laufenden Gesprächsverlauf, ohne Sitzung gibt es 401", async () => {
  await mitUmgebung(["a", "b"], async (umgebung) => {
    const anrufA = await laufenderAnruf(umgebung.store, "t_sub-gv-a", zeilen("a"));
    const anrufB = await laufenderAnruf(umgebung.store, "t_sub-gv-b", zeilen("b"));
    const stateA = await stateVon(umgebung, "a");
    const stateB = await stateVon(umgebung, "b");
    assert.deepEqual(stateA.calls.map((eintrag) => eintrag.id), [anrufA.id]);
    assert.deepEqual(stateB.calls.map((eintrag) => eintrag.id), [anrufB.id]);
    const texteVon = ({ calls: [{ transcript }] }) => transcript.map(({ text }) => text);
    const erwartet = (kennung) => zeilen(kennung).map(({ text }) => text);
    assert.deepEqual(texteVon(stateA), erwartet("a"));
    assert.deepEqual(texteVon(stateB), erwartet("b"));
    const ohneSitzung = await request("GET", `${umgebung.base}/api/self-service/state`);
    assert.equal(ohneSitzung.status, HTTP_UNAUTHORIZED);
    assert.doesNotMatch(ohneSitzung.body, new RegExp(MARKER));
  });
});

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const FRISTEN_TAKT_MS = 40;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const GESPRAECH_S = 30;
const ID = "call_4284_abschluss";
const SERVER_ZEILEN = [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent." },
  { role: "caller", text: `${MARKER} Ja, bitte?` },
  { role: "agent", text: "Danke, einen schönen Tag." },
];
const anbieterZeilen = (zeilenListe) =>
  zeilenListe.map(({ role, text }) => ({ role: role === "caller" ? "user" : role, message: text }));

const gespraech = (status, zeilenListe, zusammenfassung = "Termin vereinbart.") => ({
  conversation_id: CONV_ID,
  status,
  transcript: anbieterZeilen(zeilenListe),
  analysis: status === "done" ? { call_successful: "success", transcript_summary: zusammenfassung } : null,
  metadata: { call_duration_secs: GESPRAECH_S, phone_call: { direction: "outbound", call_id: "sip_4284" } },
});

const anrufIn = (stand) => stand.calls.find((call) => call.id === ID);
const hatBenachrichtigung = (stand) => stand.notifications.some((eintrag) => eintrag.callId === ID);
const speicherBis = (t, srv, bedingung) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return bedingung(stand) && stand;
  });

async function mitServerAufPglite({ settings = {}, anruf = {}, env = {}, zeilenImStore = SERVER_ZEILEN, zustand = {} }, lauf) {
  const el = await starteAnbieterAttrappe();
  const answeredAt = isoVor(FRISCH_S);
  const call = seedCall({
    id: ID,
    provider: "telnyx",
    twilioSid: `v3:${ID}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt,
    startedAt: answeredAt,
    elevenlabsConversationId: CONV_ID,
    elBoundAt: answeredAt,
    fristAbfrageAt: answeredAt,
    transcript: zeilenImStore.map((zeile) => ({ ...zeile, at: answeredAt })),
    ...anruf,
  });
  try {
    const srv = await starteHermesAufPglite({
      env: {
        ELEVENLABS_API_BASE: el.url,
        ELEVENLABS_API_KEY: "test-key",
        ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
        FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
        RETENTION_DAYS: String(RETENTION_DAYS),
        ...env,
      },
      seed: seedState({ settings, calls: [call], ...zustand }),
    });
    try {
      await lauf({ srv, el });
    } finally {
      await srv.stop();
    }
  } finally {
    await el.close();
  }
}

const texteIn = (stand) => anrufIn(stand).transcript.map((beitrag) => beitrag.text);

const EIGENE_ZUSAMMENFASSUNG = "Termin vereinbart.";
const modellServer = http.createServer((anfrage, antwort) => {
  anfrage.resume();
  anfrage.on("end", () => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({
      id: "msg_8555_verlauf",
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5",
      content: [{ type: "text", text: JSON.stringify({ summary: EIGENE_ZUSAMMENFASSUNG, actionItems: [], objective_achieved: true }) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 5 },
    }));
  });
});
await new Promise((bereit) => modellServer.listen(0, "127.0.0.1", bereit));
after(() => new Promise((zu) => modellServer.close(zu)));

test("#8555: abgeschlossener Anruf mit Zusammenfassung behält keinen Gesprächsverlauf nach dem Abschluss", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}` } }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("done", SERVER_ZEILEN));
    const stand = await speicherBis(t, srv, hatBenachrichtigung);
    assert.equal(anrufIn(stand).status, "completed");
    assert.deepEqual(texteIn(stand), []);
    assert.equal(anrufIn(stand).summary, EIGENE_ZUSAMMENFASSUNG);
  });
});

const DIAGNOSE_ENV = { DIAGNOSTIC_RETENTION_DAYS: "7", ANTHROPIC_BASE_URL: "http://127.0.0.1:9" };
const summaryZeileDa = (srv) => /\[summary\]/.test(srv.stdout);

const SCHEITERNDE_ZUSAMMENFASSUNG = [
  ["mit vorläufiger Kurzfassung von ElevenLabs und ohne Kundenbereich", gespraech("done", SERVER_ZEILEN), "0"],
  ["ohne Kurzfassung", gespraech("done", SERVER_ZEILEN, null), "30"],
];

for (const [name, antwort, retentionDays] of SCHEITERNDE_ZUSAMMENFASSUNG) {
  test(`#8555 K4.1/K4.3: Diagnose-Anruf ${name}, die eigene Zusammenfassung scheitert -> das Transkript bleibt für den nächsten Versuch, keine Meldung`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServerAufPglite(
      { anruf: { diagnostic: true }, env: { ...DIAGNOSE_ENV, RETENTION_DAYS: retentionDays } },
      async ({ srv, el }) => {
        el.setzeAntwort(antwort);
        await srv.warteBis(t, () => summaryZeileDa(srv));
        await srv.abschlussAbwarten();
        const stand = await srv.leseSpeicher();
        assert.equal(anrufIn(stand).diagnostic, true, "der gesäte Anruf ist auf Postgres ein Diagnose-Anruf");
        assert.notDeepEqual(texteIn(stand), [], "ohne gespeicherte Zusammenfassung bleibt das Transkript");
        assert.equal(hatBenachrichtigung(stand), false, "keine Meldung trägt die Kurzfassung als Zusammenfassung");
      },
    );
  });
}

test("#8555: Diagnose-Anruf mit Status failed behält das Transkript nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite(
    { anruf: { diagnostic: true }, env: { ...DIAGNOSE_ENV, RETENTION_DAYS: "30" } },
    async ({ srv, el }) => {
      el.setzeAntwort(gespraech("failed", SERVER_ZEILEN));
      await speicherBis(t, srv, hatBenachrichtigung);
      const stand = await srv.leseSpeicher();
      assert.equal(anrufIn(stand).diagnostic, true, "der gesäte Anruf ist auf Postgres ein Diagnose-Anruf");
      assert.deepEqual(texteIn(stand), []);
    },
  );
});

test("Kriterium 3: der Löschlauf entfernt das Transkript eines Diagnose-Anrufs nach der Diagnose-Frist", async () => {
  const alt = (tage) => new Date(Date.now() - tage * 24 * 60 * 60 * 1000).toISOString();
  const abgelaufen = seedCall({ id: "call_diag_alt", status: "completed", diagnostic: true, endedAt: alt(10), transcript: [{ role: "caller", text: "Geheim", at: alt(10) }] });
  const frisch = seedCall({ id: "call_diag_frisch", status: "completed", diagnostic: true, endedAt: alt(1), transcript: [{ role: "caller", text: "Geheim", at: alt(1) }] });
  const srv = await starteHermesAufPglite({
    env: { DIAGNOSTIC_RETENTION_DAYS: "7", RETENTION_DAYS: "0" },
    seed: seedState({ calls: [abgelaufen, frisch] }),
  });
  try {
    const stand = await srv.leseSpeicher();
    for (const id of [abgelaufen.id, frisch.id]) {
      assert.equal(stand.calls.find((call) => call.id === id).diagnostic, true, `${id} ist auf Postgres ein Diagnose-Anruf`);
    }
    assert.deepEqual(stand.calls.find((call) => call.id === "call_diag_alt").transcript, []);
    const frischAngelegt = stand.calls.find((call) => call.id === "call_diag_frisch");
    assert.equal(frischAngelegt.transcript.length, 1);
  } finally {
    await srv.stop();
  }
});

const BEENDET = {
  id: "call_gv_canary",
  direction: "outbound",
  status: "completed",
  to: ZIEL,
  startedAt: "2026-11-14T10:00:00.000Z",
  answeredAt: "2026-11-14T10:00:05.000Z",
  endedAt: "2026-11-14T10:03:00.000Z",
  summary: "Termin vereinbart.",
  transcript: zeilen("canary"),
};
const WERKZEUG_ARGUMENTE = {
  place_call: { to: ZIEL, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", confirmation_code: "c" },
  await_call_event: { call_id: BEENDET.id },
  answer_consult: { call_id: BEENDET.id, event_id: "evt_gv", status: "working" },
  get_call_status: { call_id: BEENDET.id, language: "de" },
  get_call_result: { call_id: BEENDET.id, language: "de" },
  list_calls: { language: "de" },
  get_agent_status: { language: "de" },
  get_agent_number: { language: "de" },
  cancel_call: { call_id: BEENDET.id },
};

test("Kriterium 5: kein MCP-Werkzeug gibt das Transkript eines beendeten Anrufs aus", async () => {
  const optionen = mitTexterzeugung({ consultAllowed: true, uiHost: { enabled: true }, language: "de" });
  const gateway = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const body = req.url.endsWith("/cancel")
      ? { status: "cancelled" }
      : { ...BEENDET, calls: [BEENDET], callId: BEENDET.id, event: "done", entries: [] };
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  const server = new McpServer({ name: "hermes-gv", version: "0.0.0" });
  registerTools(server, optionen);
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "hermes-gv-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.length > 0);
    for (const tool of tools) {
      const antwort = await client.callTool({ name: tool.name, arguments: WERKZEUG_ARGUMENTE[tool.name] ?? {} });
      const modellSichtbar = JSON.stringify({ content: antwort.content, structuredContent: antwort.structuredContent });
      assert.doesNotMatch(modellSichtbar, new RegExp(MARKER), `${tool.name}: kein Transkript`);
    }
    const status = await client.callTool({ name: "get_call_status", arguments: { call_id: BEENDET.id, language: "de" } });
    assert.deepEqual(status.structuredContent.last_transcript_lines, []);
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await client.close();
    await server.close();
    await new Promise((resolve) => gateway.close(resolve));
  }
});

test("#8555 K5.1: kein MCP-Werkzeug trägt den Gesprächsinhalt eines beendeten Anrufs irgendwo im Ergebnis, auch nicht im _meta; get_call_result hat im _meta nur hermes/locale und hermes/labels", async () => {
  const optionen = mitTexterzeugung({ consultAllowed: true, uiHost: { enabled: true }, language: "de" });
  const gateway = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const body = req.url.endsWith("/cancel")
      ? { status: "cancelled" }
      : { ...BEENDET, calls: [BEENDET], callId: BEENDET.id, event: "done", entries: [] };
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  const server = new McpServer({ name: "hermes-gv-meta", version: "0.0.0" });
  registerTools(server, optionen);
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "hermes-gv-meta-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "get_call_result"));
    for (const tool of tools) {
      const antwort = await client.callTool({ name: tool.name, arguments: WERKZEUG_ARGUMENTE[tool.name] ?? {} });
      assert.doesNotMatch(JSON.stringify(antwort), new RegExp(MARKER), `${tool.name}: kein Transkript im Ergebnis`);
      if (tool.name !== "get_call_result") continue;
      const meta = antwort._meta ?? {};
      assert.deepEqual(Object.keys(meta).filter((schluessel) => !["hermes/locale", "hermes/labels"].includes(schluessel)), []);
    }
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await client.close();
    await server.close();
    await new Promise((resolve) => gateway.close(resolve));
  }
});

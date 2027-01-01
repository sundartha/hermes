import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { registerTools, toolErrorText } from "../../src/mcp/mcp-tools.ts";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { MCP_TEXTS, MCP_ERROR_CODE, MCP_DENIAL_TEXTS } from "../../src/i18n/eingang.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { seedState, startIdp, mcpPost, toolCall, readToolResult, PLAN_PRICE_BOOT_ENV, stdioServerTransport } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FROZEN = 403;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_SERVER_ERROR = 500;

const FORBIDDEN_WORDS =
  /tarif|upgrade|\bplans?\b|pricing|price|preis|\babo\b|abonn|subscri|forfait/i;
const ENV_NAME_PATTERN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;
const HTTP_LEAK_PATTERN = /HTTP \d{3}|fetch failed/;
const GERMAN_SIGNAL_WORDS = /\b(Anruf|nicht|bitte|gesperrt|Konto)\b/i;

const VERWEIST_AUF_TARIFWECHSEL = new Set(["en.denials.minutes"]);

function assertNeutralText(text, label) {
  assert.ok(text && text.trim().length > 0, `${label}: darf nicht leer sein`);
  if (!VERWEIST_AUF_TARIFWECHSEL.has(label)) assert.doesNotMatch(text, FORBIDDEN_WORDS, `${label}: Abo-/Upgrade-Wort gefunden`);
  assert.doesNotMatch(text, ENV_NAME_PATTERN, `${label}: sieht wie ein Env-Name aus`);
  assert.doesNotMatch(text, HTTP_LEAK_PATTERN, `${label}: roher HTTP-/Netzwerk-Leak`);
  assert.doesNotMatch(text, /\d/, `${label}: enthaelt eine Ziffer`);
}

test("T2: jeder Ablehnungstext (nur Englisch) und die fuenf neuen englischen Fehlertexte sind neutral", () => {
  assert.deepEqual(Object.keys(MCP_DENIAL_TEXTS), ["en"], "MCP_DENIAL_TEXTS hat nur noch den Schluessel en");
  for (const [grund, txt] of Object.entries(MCP_DENIAL_TEXTS.en))
    assertNeutralText(txt, `en.denials.${grund}`);
  for (const code of [
    MCP_ERROR_CODE.DENIAL_UNKNOWN,
    MCP_ERROR_CODE.NOT_FOUND,
    MCP_ERROR_CODE.NOT_PERMITTED,
    MCP_ERROR_CODE.REQUEST_REJECTED,
    MCP_ERROR_CODE.CALL_START_REJECTED,
  ])
    assertNeutralText(MCP_TEXTS.en.errors[code], `en.errors.${code}`);
  for (const [grund, txt] of Object.entries(MCP_DENIAL_TEXTS.en))
    assert.doesNotMatch(txt, GERMAN_SIGNAL_WORDS, `en.denials.${grund}: deutsches Signalwort`);
  assert.doesNotMatch(
    MCP_TEXTS.en.errors[MCP_ERROR_CODE.CALL_START_REJECTED],
    /try again/i,
    "nach einem gescheiterten Anrufstart lädt der Text nicht zum sofortigen Wiederholen ein, sonst ruft Hermes doppelt an",
  );
});

test("T3 (Draht HTTP /mcp, Legacy/Bootstrap): OUTBOUND_FROZEN liefert bei franzoesischem Auftrag den neutralen englischen Text, kein Env-Name", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { OUTBOUND_FROZEN: "true" },
  });
  try {
    const before = (await srv.leseSpeicher()).calls.length;
    const placeCallArgs = {
      to: "+4915112345678",
      objective: "Termin vereinbaren",
      opening_sentence: satzAusAuftrag("Termin vereinbaren", "fr"),
      language: "fr",
    };
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", placeCallArgs));
    const result = await readToolResult(res);
    assert.equal(result.isError, true, "frozen ist ein Fehlerergebnis");
    const text = result.content[0].text;
    assert.equal(text, MCP_TEXTS.en.denials.frozen, "der Sperrtext an die KI ist in jeder Startsprache englisch");
    assert.doesNotMatch(text, /OUTBOUND_FROZEN/, "kein Env-Name im Tool-Text");
    assert.equal((await srv.leseSpeicher()).calls.length, before, "kein Call entstanden");

    const apiRes = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "+4915112345678", objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
    });
    assert.equal(apiRes.status, HTTP_FROZEN);
    const apiBody = await apiRes.json();
    assert.equal(apiBody.error, "frozen", "REST-error ist die Kennung des Sperrgrunds");
    assert.equal(apiBody.reason, "frozen", "REST traegt additiv den Grund");
    assert.equal((await srv.leseSpeicher()).calls.length, before, "auch die direkte REST-Ablehnung erzeugt keinen Call");
  } finally {
    await srv.stop();
  }
});

const T4_TARGET = "+4915112345678";
const T4_TENANT = "tenant-t2-09-oauth";
const T4_SUB = "sub-t2-09-oauth";
const T4_NUMBER = "+4915110000099";
const T4_SECONDS_PER_DAY = 86400;
const T4_MS_PER_SECOND = 1000;
const T4_PERIOD_START_DAYS_AGO = 5;
const T4_PERIOD_START_SEC =
  Math.floor(Date.now() / T4_MS_PER_SECOND) - T4_PERIOD_START_DAYS_AGO * T4_SECONDS_PER_DAY;
const T4_STARTER_MIN = 30;

function t4MinutesExhaustedSeed() {
  const state = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: T4_TENANT,
        status: "active",
        idpSubject: T4_SUB,
        ownerName: "T2-09 OAuth Tenant",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: T4_PERIOD_START_SEC,
      },
    ],
    numbers: [
      {
        id: "num_t4_oauth",
        e164: T4_NUMBER,
        tenantId: T4_TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    profiles: { [T4_TENANT]: { maxCallsPerHour: null } },
  });
  state.usageEvents = [
    {
      id: "ue_t4_oauth",
      tenantId: T4_TENANT,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: T4_STARTER_MIN,
      costCents: 0,
      occurredAt: new Date().toISOString(),
      stripeMeterSent: false,
    },
  ];
  return state;
}

test("T4 (Draht HTTP /mcp, OAuth, echtes Minuten-Gate): erschoepfte Plan-Minuten -> isError mit dem Tabellentext, REST 402 reason=minutes, kein Call", async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({
    env: {
      ...PLAN_PRICE_BOOT_ENV,
      MULTI_TENANT: "true",
      PAYMENT_ENABLED: "true",
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_test_x",
      STRIPE_API_BASE: "http://127.0.0.1:9",
      NUMBER_SETUP_FEE_CENTS: "500",
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
    },
    seed: t4MinutesExhaustedSeed(),
  });
  try {
    const before = (await srv.leseSpeicher()).calls.length;
    const token = await idp.sign({ sub: T4_SUB });
    const placeCallArgs = { to: T4_TARGET, objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" };
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", placeCallArgs));
    const result = await readToolResult(res);
    assert.equal(result.isError, true, "erschoepfte Minuten -> Fehlerergebnis");
    assert.equal(
      result.content[0].text,
      MCP_TEXTS.en.denials.minutes,
      "Wortlaut-Pin gegen den Tabellentext (Startsprache en, deterministisch gesetzt)",
    );
    assert.equal((await srv.leseSpeicher()).calls.length, before, "kein Call entstanden");

    const apiRes = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Internal-Identity": T4_SUB },
      body: JSON.stringify({ to: T4_TARGET, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
    });
    assert.equal(apiRes.status, HTTP_PAYMENT_REQUIRED);
    const apiBody = await apiRes.json();
    assert.equal(apiBody.reason, "minutes", "REST traegt additiv den Grund");
    assert.equal(
      (await srv.leseSpeicher()).calls.length,
      before,
      "auch die direkte REST-Ablehnung erzeugt keinen Call",
    );
  } finally {
    await srv.stop();
    await idp.close();
  }
});

function sendJson(res, { status = HTTP_OK, body = undefined } = {}) {
  if (body === undefined) {
    res.writeHead(status);
    return res.end();
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const ACTION_ITEM_ID = "ai_internal_secret_123";
const ACTION_ITEM_TEXT = "Rueckruf wegen Termin";

async function withStdioClient(gatewayUrl, run) {
  const { transport } = stdioServerTransport({ GATEWAY_URL: gatewayUrl });
  const client = new Client({ name: "hermes-t2-09-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    return await run(client);
  } finally {
    await client.close();
  }
}

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    tool(...args) {
      const [name, , , handler] = args;
      handlers.set(name, handler);
    },
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

async function withFixedGateway(response, run) {
  const server = http.createServer((req, res) => sendJson(res, response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    await run();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("list_action_items zeigt den Text der Aufgabe, aber weder ihre interne Kennung noch einen Vorsatz in Klammern", async () => {
  const aufgaben = { actionItems: [{ id: ACTION_ITEM_ID, done: false, text: ACTION_ITEM_TEXT }] };
  await withFixedGateway({ body: aufgaben }, async () => {
    const ergebnis = await captureTools({ language: "de" }).get("list_action_items")({});
    assert.equal(ergebnis.isError, undefined);
    const { text } = ergebnis.content[0];
    assert.ok(text.includes(ACTION_ITEM_TEXT), text);
    assert.ok(!text.includes(ACTION_ITEM_ID), text);
    assert.ok(!text.includes("["), text);
  });
});

const UNBEKANNTE_ANRUF_ID = "call_gibt_es_nicht";
const ANRUF_NICHT_GEFUNDEN =
  "No call with this ID was found for your account. list_calls shows the recent calls.";

test("get_call_result mit unbekannter ID: ueber /mcp (Sitzungssprache de) und ueber stdio derselbe englische Text", async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: UNBEKANNTE_ANRUF_ID, language: "de" }));
    const ueberHttp = await readToolResult(res);
    assert.equal(ueberHttp.isError, true);
    assert.equal(ueberHttp.content[0].text, ANRUF_NICHT_GEFUNDEN, "/mcp mit deutscher Sitzungssprache liefert den englischen Fehlertext");

    await withStdioClient(srv.localUrl, async (client) => {
      const ueberStdio = await client.callTool({ name: "get_call_result", arguments: { call_id: UNBEKANNTE_ANRUF_ID, language: "en" } });
      assert.equal(ueberStdio.isError, true);
      assert.equal(ueberStdio.content[0].text, ANRUF_NICHT_GEFUNDEN, "stdio liefert denselben englischen Fehlertext");
    });
  } finally {
    await srv.stop();
  }
});

const UNREACHABLE_GATEWAY_URL = "http://127.0.0.1:1";

async function networkErrorText(ctx, antwortsprache) {
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = UNREACHABLE_GATEWAY_URL;
  try {
    const result = await captureTools(ctx).get("get_agent_number")({ language: antwortsprache });
    assert.equal(result.isError, true);
    return result.content[0].text;
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
  }
}

test("T8a: Netzfehler ist in jeder Sitzungssprache englisch, auch ohne oder mit unbekannter Sprache", async () => {
  const englisch = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];
  for (const language of [...SUPPORTED_LANGUAGES, undefined, "xx"]) {
    const antwortsprache = SUPPORTED_LANGUAGES.includes(language) ? language : "en";
    const text = await networkErrorText({ language }, antwortsprache);
    assert.equal(text, englisch, `language=${language}: Fehlertext ist englisch`);
    assertNeutralText(text, `language=${language}`);
  }
});

const UNKNOWN_ERROR_MESSAGE = "connect ECONNREFUSED 10.20.30.40:5432 geheim-intern";
const UNKNOWN_ERROR_ADDRESS = "10.20.30.40";
const UNKNOWN_ERROR_PORT = 5432;
const UNKNOWN_ERROR_STACK_MARKER = "at interneFunktion (/srv/hermes/src/geheim.js:12:34)";

function unknownToolError() {
  const err = new Error(UNKNOWN_ERROR_MESSAGE);
  err.address = UNKNOWN_ERROR_ADDRESS;
  err.port = UNKNOWN_ERROR_PORT;
  err.stack = `Error: ${UNKNOWN_ERROR_MESSAGE}\n    ${UNKNOWN_ERROR_STACK_MARKER}`;
  return err;
}

function assertNoErrorInternals(text, label) {
  assert.ok(!text.includes(UNKNOWN_ERROR_MESSAGE), `${label}: Fehlermeldung im Text`);
  assert.ok(!text.includes(UNKNOWN_ERROR_ADDRESS), `${label}: Adresse im Text`);
  assert.ok(!text.includes(UNKNOWN_ERROR_STACK_MARKER), `${label}: Stapel im Text`);
  assert.doesNotMatch(text, /ECONNREFUSED|geheim|\/srv\//, `${label}: Interna im Text`);
}

test("[NIE1] ein unbekannter Werkzeugfehler zeigt nur den neutralen englischen UPSTREAM_UNREACHABLE-Text", (t) => {
  t.mock.method(console, "error", () => {});
  const text = toolErrorText(unknownToolError());
  assert.equal(text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
  assertNoErrorInternals(text, "en");
});

const RAW_DENIAL_ERROR = "Interner Ablehnungsgrund (OUTBOUND_FROZEN, HTTP 402, Tarif starter).";

test("[NIE1] ein Ablehnungsgrund des Servers wird ueber registerTools in jeder Sprache zum englischen Tabellentext, nie roh", async () => {
  for (const reason of Object.keys(MCP_TEXTS.en.denials)) {
    await withFixedGateway(
      { status: HTTP_PAYMENT_REQUIRED, body: { error: RAW_DENIAL_ERROR, reason } },
      async () => {
        for (const lang of SUPPORTED_LANGUAGES) {
          const result = await captureTools({ language: lang }).get("get_call_status")({
            call_id: "x",
            language: lang,
          });
          assert.equal(result.isError, true, `${lang}/${reason}`);
          const text = result.content[0].text;
          assert.equal(text, MCP_TEXTS.en.denials[reason], `${lang}/${reason}: Sperrtext ist englisch`);
          assert.ok(!text.includes(RAW_DENIAL_ERROR), `${lang}/${reason}: Rohtext durchgereicht`);
          assert.notEqual(text, reason, `${lang}/${reason}: rohe Kennung durchgereicht`);
        }
      },
    );
  }
});

const LAST_STATUS_BEFORE_CLIENT_ERRORS = 399;
const MIDDLE_CLIENT_ERROR_STATUS = 450;
const LAST_CLIENT_ERROR_STATUS = 499;

const STATUS_TEXT_CASES = [
  [HTTP_OK, MCP_ERROR_CODE.UPSTREAM_UNREACHABLE],
  [LAST_STATUS_BEFORE_CLIENT_ERRORS, MCP_ERROR_CODE.UPSTREAM_UNREACHABLE],
  [HTTP_BAD_REQUEST, MCP_ERROR_CODE.REQUEST_REJECTED],
  [MIDDLE_CLIENT_ERROR_STATUS, MCP_ERROR_CODE.REQUEST_REJECTED],
  [LAST_CLIENT_ERROR_STATUS, MCP_ERROR_CODE.REQUEST_REJECTED],
  [HTTP_SERVER_ERROR, MCP_ERROR_CODE.UPSTREAM_UNREACHABLE],
  [String(MIDDLE_CLIENT_ERROR_STATUS), MCP_ERROR_CODE.UPSTREAM_UNREACHABLE],
];

test("toolErrorText: HTTP-Status ohne Grund -> englischer REQUEST_REJECTED genau fuer Zahlen von 400 bis 499", (t) => {
  t.mock.method(console, "error", () => {});
  for (const [httpStatus, code] of STATUS_TEXT_CASES) {
    assert.equal(
      toolErrorText({ httpStatus }),
      MCP_TEXTS.en.errors[code],
      `httpStatus=${JSON.stringify(httpStatus)}`,
    );
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { registerTools, toolErrorText } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/mcp-texts.ts";
import { MCP_DENIAL_TEXTS } from "../../src/i18n/mcp-denial-texts.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { seedState, startIdp, mcpPost, toolCall, readToolResult, PLAN_PRICE_BOOT_ENV, stdioServerTransport } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { findPlan } from "../../src/begriffe/plans.ts";
import { starteHermesAufPglite, starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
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
});

test("Ablehnungstexte: fuer den abgeschafften Zahlungs-Halt billing_hold gibt es keinen Text mehr", () => {
  assert.equal(
    Object.hasOwn(MCP_DENIAL_TEXTS.en, "billing_hold"),
    false,
    "nach dem Loeschen des Zahlungs-Halts gibt es keinen Ablehnungsgrund billing_hold und keinen Text dafuer",
  );
});

test("T3 (Draht HTTP /mcp, Legacy/Bootstrap): OUTBOUND_FROZEN liefert bei franzoesischem Auftrag den neutralen englischen Text, kein Env-Name", async () => {
  const srv = await starteHermesAufPglite({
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
const T4_STARTER_MIN = findPlan("starter").includedMinutes;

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
  const srv = await starteHermesAufPgliteMitNutzungsereignissen({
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

test("S1 (REST): ein reiner 400-Formfehler (fehlendes Pflichtfeld) traegt KEIN reason-Feld", async () => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "+4915112345678" }),
    });
    assert.equal(res.status, HTTP_BAD_REQUEST);
    const body = await res.json();
    assert.equal("reason" in body, false, "ein reiner Eingabefehler traegt kein audit-Objekt, also kein reason");
  } finally {
    await srv.stop();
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

function makeSequentialGateway(placeCallResponses) {
  let i = 0;
  return http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (req.method === "GET" && req.url.startsWith("/api/state")) {
        return sendJson(res, {
          body: { actionItems: [{ id: ACTION_ITEM_ID, done: false, text: ACTION_ITEM_TEXT }] },
        });
      }
      const next = placeCallResponses[i];
      i += 1;
      assert.ok(next, `Gateway-Attrappe: kein weiterer canned response fuer Aufruf ${i} (${req.url})`);
      sendJson(res, next);
    });
  });
}

async function withStdioClient(gatewayUrl, run) {
  const { transport, stderr } = stdioServerTransport({ GATEWAY_URL: gatewayUrl });
  const client = new Client({ name: "hermes-t2-09-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    return await run(client, () => stderr.text);
  } finally {
    await client.close();
  }
}

test("T5 (Draht stdio, echter Kindprozess, deutscher Auftrag): Gate-Grund englisch, unbekannter Grund, Netzfehler, 500, 400-Durchreichung, Item-ID", async () => {
  const responses = [
    {
      status: HTTP_PAYMENT_REQUIRED,
      body: {
        error: "Inkludierte Plan-Minuten aufgebraucht. Bitte Tarif anpassen oder neue Abrechnungsperiode abwarten.",
        reason: "minutes",
      },
    },
    {
      status: HTTP_FROZEN,
      body: { error: "Outbound-Anrufe sind derzeit gesperrt (OUTBOUND_FROZEN).", reason: "frozen" },
    },
    { status: HTTP_PAYMENT_REQUIRED, body: { reason: "voellig_neu" } },
    { status: HTTP_SERVER_ERROR },
    { status: HTTP_BAD_REQUEST, body: { error: "objective ist zu lang (max. 300 Zeichen)." } },
  ];
  const server = makeSequentialGateway(responses);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gatewayUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await withStdioClient(gatewayUrl, async (client, stderrOf) => {
      const place = () =>
        client.callTool({
          name: "place_call",
          arguments: { to: "+4915112345678", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", "de"), language: "de" },
        });

      const minutesResult = await place();
      assert.equal(minutesResult.isError, true);
      assert.equal(minutesResult.content[0].text, MCP_TEXTS.en.denials.minutes, "der Sperrtext ist auch bei deutschem Auftrag englisch");

      const frozenResult = await place();
      assert.equal(frozenResult.isError, true);
      assert.doesNotMatch(frozenResult.content[0].text, /OUTBOUND_FROZEN/);
      assert.equal(frozenResult.content[0].text, MCP_TEXTS.en.denials.frozen, "der Pausentext ist auch bei deutschem Auftrag englisch");

      const unknownResult = await place();
      assert.equal(unknownResult.isError, true);
      assert.equal(unknownResult.content[0].text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.DENIAL_UNKNOWN], "der unbekannte Grund ist auch bei deutschem Auftrag englisch");
      assert.match(
        stderrOf(),
        /unbekannter Ablehnungsgrund.*voellig_neu/,
        "die bereinigte, unbekannte Kennung landet im Server-Log (stderr), nicht beim Client",
      );

      const serverErrorResult = await place();
      assert.equal(serverErrorResult.isError, true);
      assert.doesNotMatch(serverErrorResult.content[0].text, /HTTP 500/);

      const inputHintResult = await place();
      assert.equal(inputHintResult.isError, true);
      assert.equal(
        inputHintResult.content[0].text,
        MCP_TEXTS.en.errors[MCP_ERROR_CODE.REQUEST_REJECTED],
        "ein 400 mit Satz statt Kennung zeigt den Text von request_rejected, nicht den Satz",
      );

      const actionItemsResult = await client.callTool({ name: "list_action_items", arguments: {} });
      assert.equal(actionItemsResult.isError, undefined);
      const actionItemsText = actionItemsResult.content[0].text;
      assert.ok(!actionItemsText.includes(ACTION_ITEM_ID), "keine interne Item-ID im Text");
      assert.ok(!actionItemsText.includes("["), "kein Klammer-Praefix mehr vor dem Item-Text");
      assert.ok(
        actionItemsText.includes(ACTION_ITEM_TEXT),
        "Positiv-Kontrolle: der Item-Text bleibt sichtbar",
      );
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("T5 (Draht stdio, (d) Gateway unerreichbar, franzoesischer Auftrag): englischer Text, kein 'fetch failed' im Client-Text", async () => {
  await withStdioClient("http://127.0.0.1:1", async (client) => {
    const result = await client.callTool({
      name: "place_call",
      arguments: { to: "+4915112345678", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", "fr"), language: "fr" },
    });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
    assert.doesNotMatch(result.content[0].text, /fetch failed/);
  });
});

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

test("T6: 404 -> NOT_FOUND, 403 ohne reason -> NOT_PERMITTED, 409 ausserhalb answer_consult -> REQUEST_REJECTED, in jeder Sitzungssprache englisch", async () => {
  const NOT_FOUND = 404;
  const NOT_PERMITTED = 403;
  const CONFLICT = 409;
  for (const lang of SUPPORTED_LANGUAGES) {
    await withFixedGateway({ status: NOT_FOUND, body: { error: "nicht gefunden" } }, async () => {
      const handlers = captureTools({ language: lang });
      const result = await handlers.get("get_call_status")({ call_id: "does-not-exist", language: lang });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.NOT_FOUND], `${lang}: Fehlertext ist englisch`);
    });
    await withFixedGateway({ status: NOT_PERMITTED, body: { error: "verboten" } }, async () => {
      const handlers = captureTools({ language: lang });
      const result = await handlers.get("get_call_status")({ call_id: "x", language: lang });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.NOT_PERMITTED], `${lang}: Fehlertext ist englisch`);
    });
    await withFixedGateway({ status: CONFLICT, body: { error: "konflikt" } }, async () => {
      const handlers = captureTools({ language: lang });
      const result = await handlers.get("get_call_status")({ call_id: "x", language: lang });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.REQUEST_REJECTED], `${lang}: Fehlertext ist englisch`);
    });
  }
});

const PROVIDER_REJECTED_STATUS = 502;
const ORIGINATE_FAILED_STATUS = 500;
const GATE_ERROR_STATUS = 503;
const NO_RETRY_INVITATION = /try again|erneut versuchen|réessayer/i;

test("T7 (Draht, lokaler Harness): place_call-5xx ohne reason -> englischer CALL_START_REJECTED in jeder Sprache, verweist auf list_calls statt auf sofortiges Wiederholen", async () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    for (const status of [ORIGINATE_FAILED_STATUS, PROVIDER_REJECTED_STATUS]) {
      await withFixedGateway(
        { status, body: { error: "Provider hat den Anruf abgelehnt (HTTP 502)." } },
        async () => {
          const handlers = captureTools({ language: lang });
          const result = await handlers.get("place_call")({
            to: "+4915112345678",
            objective: "Termin vereinbaren",
            opening_sentence: satzAusAuftrag("Termin vereinbaren", lang),
            language: lang,
          });
          assert.equal(result.isError, true, `status=${status}`);
          const text = result.content[0].text;
          assert.equal(text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.CALL_START_REJECTED], `${lang} status=${status}: Fehlertext ist englisch`);
          assertNeutralText(text, `${lang}.CALL_START_REJECTED (status=${status})`);
          assert.doesNotMatch(
            text,
            NO_RETRY_INVITATION,
            `${lang}.CALL_START_REJECTED (status=${status}): laedt nicht zum sofortigen Wiederholen ein`,
          );
        },
      );
    }
    await withFixedGateway(
      { status: GATE_ERROR_STATUS, body: { error: "Sicherheitspruefung nicht abgeschlossen.", reason: "gate_error" } },
      async () => {
        const handlers = captureTools({ language: lang });
        const result = await handlers.get("place_call")({
          to: "+4915112345678",
          objective: "Termin vereinbaren",
          opening_sentence: satzAusAuftrag("Termin vereinbaren", lang),
          language: lang,
        });
        assert.equal(result.isError, true);
        assert.equal(result.content[0].text, MCP_TEXTS.en.denials.gate_error, `${lang}: Sperrtext ist englisch`);
      },
    );
  }
});

const UNBEKANNTE_ANRUF_ID = "call_gibt_es_nicht";
const ANRUF_NICHT_GEFUNDEN =
  "No call with this ID was found for your account. list_calls shows the recent calls.";

test("get_call_result mit unbekannter ID: ueber /mcp (Sitzungssprache de) und ueber stdio derselbe englische Text", async () => {
  const srv = await starteHermesAufPglite();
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
const LAST_RESORT_TEXT = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];
const NETWORK_ERROR = new TypeError("fetch failed");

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

test("T8b: ohne Text-Buendel liefern Netzfehler und Sperrgrund den englischen Text, kein Wurf", (t) => {
  t.mock.method(console, "error", () => {});
  const text = toolErrorText(NETWORK_ERROR);
  assert.equal(text, LAST_RESORT_TEXT);
  assertNeutralText(text, "Netzfehler");
  assert.equal(toolErrorText({ reason: "frozen" }), MCP_TEXTS.en.denials.frozen, "der Sperrgrund kommt aus der englischen Tabelle");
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

test("[NIE1] ein unerreichbares Gateway zeigt dem Modell ueber registerTools in jeder Sprache den englischen Text, weder Meldung, Stapel noch Adresse", async () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const text = await networkErrorText({ language: lang }, lang);
    assert.equal(text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE], `${lang}: Fehlertext ist englisch`);
    assert.doesNotMatch(
      text,
      /fetch failed|ECONNREFUSED|127\.0\.0\.1|\n\s+at /,
      `${lang}: Interna im Text`,
    );
  }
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

const UNKNOWN_DENIAL_RAW = "Voellig_NEU-42 x_ablehnung_mit_sehr_langer_interner_kennung";
const UNKNOWN_DENIAL_LOGGED = "voellig_neux_ablehnung_mit_sehr_langer_i";
const UNKNOWN_DENIAL_LOG_PREFIX = "[mcp] unbekannter Ablehnungsgrund:";
const UNKNOWN_ERROR_LOG_PREFIX = "[mcp] Tool-Fehler ohne bekannte Kennung:";

test("toolErrorText: unbekannter Ablehnungsgrund -> englischer DENIAL_UNKNOWN, bereinigte Kennung im Server-Log", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const text = toolErrorText({ reason: UNKNOWN_DENIAL_RAW, httpStatus: HTTP_PAYMENT_REQUIRED });
  assert.equal(text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.DENIAL_UNKNOWN], "der unbekannte Grund ist englisch");
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [[UNKNOWN_DENIAL_LOG_PREFIX, UNKNOWN_DENIAL_LOGGED]],
  );
});

test("toolErrorText: ohne Fehlerobjekt neutraler englischer Text, kein Wurf, Log ohne Inhalt", (t) => {
  const error = t.mock.method(console, "error", () => {});
  for (const err of [undefined, null]) {
    assert.equal(toolErrorText(err), MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE], String(err));
  }
  assert.deepEqual(
    error.mock.calls.map((call) => call.arguments),
    [
      [UNKNOWN_ERROR_LOG_PREFIX, undefined, undefined],
      [UNKNOWN_ERROR_LOG_PREFIX, undefined, undefined],
    ],
  );
});

test("toolErrorText: ein unbekannter Fehler landet mit Name und Meldung nur im Server-Log", (t) => {
  const error = t.mock.method(console, "error", () => {});
  const text = toolErrorText(new TypeError("fetch failed"));
  assert.equal(text, MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
  assert.deepEqual(
    error.mock.calls.map((call) => call.arguments),
    [[UNKNOWN_ERROR_LOG_PREFIX, "TypeError", "fetch failed"]],
  );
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

const INPUT_HINT = "objective ist zu lang (max. 300 Zeichen).";

test("toolErrorText: ein 400-Satz des Servers geht nicht mehr wortgleich an das Modell, sondern als request_rejected", () => {
  assert.equal(
    toolErrorText({ httpStatus: HTTP_BAD_REQUEST, inputHint: INPUT_HINT }),
    MCP_TEXTS.en.errors[MCP_ERROR_CODE.REQUEST_REJECTED],
    "MCP reicht keinen 400-Text mehr wörtlich durch",
  );
});

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { startServer, startIdp, seedState, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { PROBE_ZUGANG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { registerTools } from "../../src/mcp-tools.js";
import { WIDGET_CONTENT_LOCALE_META_KEY } from "../../src/ui/widget-i18n.js";
import { localeFor } from "../../src/i18n/locales.ts";
import { DEFAULT_LANGUAGE, setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { metrics } from "../../src/metrics.ts";
import {
  gateTexteVon,
  klammerImSprechtextAblehnung,
  leitungsplatzAblehnung,
  makeOutboundGates,
} from "../../src/telephony/outbound-gates.js";
import { LEITUNGSPLATZ_ENTSCHEIDUNG } from "../../src/store.js";
import { mitRoutenServer, postJson } from "./routen-server.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const vorherigeStandardsprache = DEFAULT_LANGUAGE;
before(() => setWorldDefaultLanguageEnabled(true));
after(() => setWorldDefaultLanguageEnabled(vorherigeStandardsprache === "en"));

function captureTools(ctx) {
  const handlers = new Map();
  registerTools({ registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} }, ctx);
  return handlers;
}

async function withGateway(body, fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await new Promise((resolve) => server.close(resolve));
  }
}

const abgeschlossen = (zusatz) => ({
  id: "call_s1",
  status: "completed",
  direction: "outbound",
  transcript: [],
  ...zusatz,
});

async function ergebnisVon(anruf) {
  return withGateway(anruf, async () => {
    const handlers = captureTools({ scopedTenant: "T" });
    return handlers.get("get_call_result")({ call_id: "call_s1" });
  });
}

test("get_call_result: ein Anruf mit language=fr bekommt die französische Platzhalter-Zusammenfassung und Inhaltssprache fr", async () => {
  const antwort = await ergebnisVon(abgeschlossen({ language: "fr" }));
  assert.equal(antwort.structuredContent.result_summary, localeFor("fr").mcp.awaitSummary);
  assert.equal(antwort._meta[WIDGET_CONTENT_LOCALE_META_KEY], "fr");
});

test("get_call_result: ein Anruf ohne language bekommt die deutsche Platzhalter-Zusammenfassung und Inhaltssprache de", async () => {
  const antwort = await ergebnisVon(abgeschlossen({}));
  assert.equal(antwort.structuredContent.result_summary, localeFor("de").mcp.awaitSummary);
  assert.equal(antwort._meta[WIDGET_CONTENT_LOCALE_META_KEY], "de");
});

test("get_call_result: fehlgeschlagener Anruf mit language=fr trägt den französischen Fehlertext, ohne language den deutschen", async () => {
  const fr = await ergebnisVon(abgeschlossen({ status: "failed", failureReason: "no_answer", language: "fr" }));
  const de = await ergebnisVon(abgeschlossen({ status: "failed", failureReason: "no_answer" }));
  assert.equal(fr.structuredContent.result_summary, localeFor("fr").mcp.callFailedSummary("no_answer"));
  assert.equal(de.structuredContent.result_summary, localeFor("de").mcp.callFailedSummary("no_answer"));
  assert.notEqual(fr.structuredContent.result_summary, de.structuredContent.result_summary);
});

test("get_call_result: laufender Anruf meldet 'noch aktiv' in der Startsprache des Anrufs", async () => {
  const fr = await ergebnisVon(abgeschlossen({ status: "active", language: "fr" }));
  const de = await ergebnisVon(abgeschlossen({ status: "active" }));
  assert.equal(fr.content[0].text, localeFor("fr").mcp.callStillRunning);
  assert.equal(de.content[0].text, localeFor("de").mcp.callStillRunning);
});


test("get_call_status: Sprecherrollen der letzten Zeilen folgen der Startsprache des Anrufs", async () => {
  const lesen = (language) =>
    withGateway(
      abgeschlossen({ status: "active", language, transcript: [{ role: "counterparty", text: "Hallo" }] }),
      () => captureTools({ scopedTenant: "T" }).get("get_call_status")({ call_id: "call_s1" }),
    );
  const fr = await lesen("fr");
  const de = await lesen(undefined);
  assert.deepEqual(fr.structuredContent.last_transcript_lines, [`${localeFor("fr").mcp.roleCounterparty}: Hallo`]);
  assert.deepEqual(de.structuredContent.last_transcript_lines, [`${localeFor("de").mcp.roleCounterparty}: Hallo`]);
});

test("/mcp list_calls: Leerliste und Inhaltssprache ohne Anruf sind deutsch, auch bei Weltstandard en", async () => {
  const srv = await startServer({ env: { MCP_AUTH: "token", MCP_AUTH_TOKEN: "t-startsprache-probe", MCP_UI_ENABLED: "true" } });
  try {
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, "t-startsprache-probe", toolCall("list_calls")));
    assert.equal(antwort.content[0].text, localeFor("de").mcp.emptyCalls);
    assert.equal(antwort._meta[WIDGET_CONTENT_LOCALE_META_KEY], "de");
  } finally {
    await srv.stop();
  }
});

test("Probe-MCP list_calls: Leerliste ohne Anruf ist deutsch, auch bei Weltstandard en", async () => {
  const idp = await startIdp();
  const srv = await startServer({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, HERMES_PROBE_TOKEN: PROBE_ZUGANG_SCHLUESSEL },
    seed: seedState({}),
  });
  try {
    const antwort = await readToolResult(
      await mcpPost(`${srv.localUrl}/intern/probe/mcp`, PROBE_ZUGANG_SCHLUESSEL, toolCall("list_calls")),
    );
    assert.equal(antwort.content[0].text, localeFor("de").mcp.emptyCalls);
  } finally {
    await srv.stop();
    await idp.close();
  }
});

const PLAIN_PROFILE = Object.freeze({ unrestricted: false, allowedCountryCodes: null, maxCallsPerHour: null, allowedNumbers: [] });

function gateDeps(overrides = {}) {
  return {
    store: mitSperreGelesen({
      countOutboundCallsSince: () => 0,
      tenantGeo: () => ({ country: "DE" }),
      tenantPrivateNumber: () => null,
      load: () => ({ numbers: [] }),
      ...overrides,
    }),
    config: withConfigNamespaces({
      outboundFrozen: false,
      allowedCountryCodes: ["+49"],
      maxCallsPerHour: 100,
      perTargetWindowMs: 3600000,
      perTargetCallCap: 100,
      platformSpendCapCents: 800,
    }),
    requestTenant: () => "T",
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
  };
}

const gateCtx = (language) => ({
  req: {},
  to: "+15551234567",
  b: {},
  requestedBy: "owner",
  tenantId: "T",
  profile: PLAIN_PROFILE,
  language,
});

test("Land-Gate: die Ablehnung folgt der Startsprache des Anrufs, ohne Startsprache deutsch", async () => {
  const { gates } = makeOutboundGates(gateDeps());
  const numberGate = gates.find((g) => g.name === "number_gate");
  const fr = await numberGate.run(gateCtx("fr"));
  const ohne = await numberGate.run(gateCtx(undefined));
  assert.equal(fr.body.error, localeFor("fr").gates.countryBlocked("+15551234567"));
  assert.equal(ohne.body.error, localeFor("de").gates.countryBlocked("+15551234567"));
});

test("KYC-Gate: die Ablehnung folgt der Startsprache des Anrufs", async () => {
  const { gates } = makeOutboundGates(gateDeps({ kycReached: () => false }));
  const kycGate = gates.find((g) => g.name === "kyc");
  const fr = await kycGate.run(gateCtx("fr"));
  const ohne = await kycGate.run(gateCtx(undefined));
  assert.equal(fr.body.error, localeFor("fr").gates.kycInsufficient);
  assert.equal(ohne.body.error, localeFor("de").gates.kycInsufficient);
});

test("Klammer-im-Sprechtext, Leitungsplatz und Warteschlange: Text folgt der Startsprache des Anrufs", () => {
  const ctx = (language) => ({ ...gateCtx(language), tenantId: "T" });
  assert.equal(klammerImSprechtextAblehnung({ ctx: ctx("fr"), tenantId: "T" }).body.error, localeFor("fr").gates.klammerImSprechtext);
  assert.equal(klammerImSprechtextAblehnung({ ctx: ctx(undefined), tenantId: "T" }).body.error, localeFor("de").gates.klammerImSprechtext);
  const voll = LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL;
  assert.equal(leitungsplatzAblehnung({ ctx: ctx("fr"), entscheidung: voll }).body.error, localeFor("fr").gates.concurrentLimit);
  assert.equal(leitungsplatzAblehnung({ ctx: ctx(undefined), entscheidung: voll }).body.error, localeFor("de").gates.concurrentLimit);
  assert.equal(gateTexteVon("fr").queueUnavailable, localeFor("fr").gates.queueUnavailable);
  assert.equal(gateTexteVon(undefined).queueUnavailable, localeFor("de").gates.queueUnavailable);
});

async function ablehnungsSprachen(language) {
  const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
  const router = makeCallRoutes({
    ...vorspannDiAttrappe(),
    store: { tenantGeo: () => ({ country: "DE" }), tenantContext: () => ({ ownerName: "Ina", firstName: "Ina" }) },
    config: { voice: { elevenLabsOutbound: { enabled: false } } },
    audit: () => {},
    outboundGates: [
      {
        name: "sperre",
        run: () => ({
          status: 403,
          body: { error: "gesperrt" },
          audit: { event: "place_call_denied", detail: "grund=land", grund: "land" },
        }),
      },
    ],
    tenant: { requestTenant: () => "T", requireTenant: () => "T", tenantOwnsCall: () => false },
    arm: {},
  });
  const gemeldet = [];
  const original = metrics.logCallDenied;
  metrics.logCallDenied = (eingabe) => gemeldet.push(eingabe);
  try {
    await mitRoutenServer(router, (basis) =>
      postJson(`${basis}/api/calls`, { to: "+4917112345678", objective: "Termin", ...(language ? { language } : {}) }),
    );
  } finally {
    metrics.logCallDenied = original;
  }
  return gemeldet;
}

test("Anruf-Ablehnung meldet die Startsprache des Anrufs, ohne language de", async () => {
  assert.deepEqual(await ablehnungsSprachen("fr"), [{ grund: "land", country: "DE", language: "fr" }]);
  assert.deepEqual(await ablehnungsSprachen(undefined), [{ grund: "land", country: "DE", language: "de" }]);
});

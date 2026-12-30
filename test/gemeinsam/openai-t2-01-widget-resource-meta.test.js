import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { startIdp, mcpPost, readRpcMessage, readToolResult, seedState, externalIp, stdioServerTransport } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { chatgptEgressStand } from "../../src/ui/registry.ts";
import { woerterbuch } from "../helpers/widget-uebersetzung.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const SPRACHFELD = woerterbuch().WIDGET_LOCALE_META_KEY;

const WIDGET_COUNT = 4;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const EXTERNAL_IP = externalIp();
const PROBE_ORIGIN = "https://probe.example";
const TEST_TOKEN = "t2-01-probe-token";
const WIDGET_MIME = "text/html;profile=mcp-app";
const LEERE_CSP = { connectDomains: [], resourceDomains: [] };
const EXPECTED_META = { ui: { csp: LEERE_CSP }, "openai/widgetDomain": PROBE_ORIGIN };
const UMGEBUNG = { MCP_UI_ENABLED: "true", PUBLIC_URL: PROBE_ORIGIN };
const ANY = z.object({}).passthrough();
const SKYBRIDGE_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html+skybridge"] } },
};

const httpAnfrage = (baseUrl, token = null) => async (method, params) => {
  const antwort = await readRpcMessage(await mcpPost(`${baseUrl}/mcp`, token, { jsonrpc: "2.0", id: 1, method, params }));
  assert.equal(antwort.error, undefined, `${method} ueber HTTP liefert keinen Fehler`);
  return antwort.result;
};

const stdioAnfrage = (client) => (method, params) => client.request({ method, params }, ANY);

const rufeWerkzeug = (anfrage, name, args = {}) => anfrage("tools/call", { name, arguments: args });

async function verbindeStdio(env, capabilities) {
  const { transport } = stdioServerTransport(env);
  const client = new Client({ name: "widget-stdio-client", version: "0.0.0" }, { capabilities });
  await client.connect(transport);
  return client;
}

async function leseDraht(anfrage) {
  const { tools } = await anfrage("tools/list");
  const { resources } = await anfrage("resources/list");
  const reads = {};
  for (const { uri } of resources) reads[uri] = (await anfrage("resources/read", { uri })).contents;
  return { tools, resources, reads };
}

function pruefeWidgetInhalte({ resources, reads }) {
  assert.equal(resources.length, WIDGET_COUNT, "genau 4 Widgets");
  for (const { uri } of resources) {
    const [content] = reads[uri];
    assert.deepEqual(Object.keys(content).sort(), ["_meta", "mimeType", "text", "uri"], `${uri}: genau vier Felder`);
    assert.deepEqual(content._meta, EXPECTED_META, `${uri}: leere CSP und unsere Domain`);
    assert.equal(content.mimeType, WIDGET_MIME, `${uri}: mimeType`);
  }
}

async function starteGatewayAttrappe() {
  let antwort = {};
  const server = http.createServer((_req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(antwort));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    antworteMit: (neu) => {
      antwort = neu;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

const GATEWAY_HEIL = { agent: { number: "+15005550006" }, actionItems: [] };
const GATEWAY_KAPUTT = {};

async function pruefeSprachfeldNurBeiErfolg(anfrage, gateway) {
  gateway.antworteMit(GATEWAY_HEIL);
  const erfolg = await rufeWerkzeug(anfrage, "get_agent_number", { language: "en" });
  assert.notEqual(erfolg.isError, true, "mit heilem Gateway kein Fehler");
  assert.equal(erfolg._meta?.[SPRACHFELD], "en", "das Ergebnis nennt dem Widget die Sprache");

  gateway.antworteMit(GATEWAY_KAPUTT);
  const fehler = await rufeWerkzeug(anfrage, "get_agent_number", { language: "en" });
  assert.equal(fehler.isError, true, "eine unvollstaendige Gateway-Antwort ist ein Fehler");
  assert.equal(SPRACHFELD in (fehler._meta || {}), false, "ein Fehlerergebnis traegt kein Sprachfeld");
}

async function pruefeAufgabenOhneSprachfeld(anfrage) {
  const aufgaben = await rufeWerkzeug(anfrage, "list_action_items");
  assert.notEqual(aufgaben.isError, true, "list_action_items ist kein Fehler");
  assert.equal(SPRACHFELD in (aufgaben._meta || {}), false, "list_action_items hat kein Widget, also kein Sprachfeld");
}

const TENANT_DE = { id: "t_t201_de", sub: "sub-t201-de", country: "DE", e164: "+4915100000301" };
const TENANT_EN = { id: "t_t201_en", sub: "sub-t201-en", country: "US", e164: "+12025550301" };

function twoTenantSeed() {
  const state = {
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: TENANT_DE.id, status: "active", idpSubject: TENANT_DE.sub, country: TENANT_DE.country },
      { id: TENANT_EN.id, status: "active", idpSubject: TENANT_EN.sub, country: TENANT_EN.country },
    ],
    numbers: [],
  };
  state.numbers.push({
    id: "num_owner_t201",
    e164: "+4915199999997",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  for (const tenant of [TENANT_DE, TENANT_EN]) {
    state.numbers.push({
      id: `num_${tenant.id}`,
      e164: tenant.e164,
      tenantId: tenant.id,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
    });
  }
  return state;
}

const [CHATGPT_NETZ] = chatgptEgressStand().prefixes;
const [CHATGPT_IP] = CHATGPT_NETZ.ipv4Prefix.split("/");
const CLAUDE_IP = "160.79.104.10";
const CLOUDFLARE_IP = "172.68.0.1";

async function leseVonIp(baseUrl, token, { uri, forwardedFor, weitereKoepfe = {} }) {
  const res = await abrufMitFrist(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "X-Forwarded-For": forwardedFor,
      ...weitereKoepfe,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } }),
  });
  return (await readToolResult(res)).contents[0];
}

describe("Widgets mit OAuth-Anmeldung", () => {
  let idp;
  let srv;
  let tokenDe;
  let tokenEn;

  before(async () => {
    idp = await startIdp();
    srv = await starteHermesAufTestdatenbank({
      seed: twoTenantSeed(),
      env: { ...UMGEBUNG, MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" },
    });
    const aud = `${PROBE_ORIGIN}/mcp`;
    tokenDe = await idp.sign({ sub: TENANT_DE.sub }, { aud });
    tokenEn = await idp.sign({ sub: TENANT_EN.sub }, { aud });
  });
  after(async () => {
    await srv?.stop();
    await idp?.close();
  });

  test("Kunden aus Deutschland und den USA bekommen dieselben vier Widgets, Byte fuer Byte", async (t) => {
    if (!EXTERNAL_IP) return t.skip("keine externe Interface-IP");
    const drahtDe = await leseDraht(httpAnfrage(srv.externalUrl, tokenDe));
    const drahtEn = await leseDraht(httpAnfrage(srv.externalUrl, tokenEn));
    pruefeWidgetInhalte(drahtDe);
    pruefeWidgetInhalte(drahtEn);
    assert.deepEqual(drahtEn.reads, drahtDe.reads);
  });

  test("get_agent_number nennt dem Widget die Sprache, list_action_items ohne Widget nicht", async () => {
    for (const [land, token] of [["DE", tokenDe], ["US", tokenEn]]) {
      const ergebnis = await rufeWerkzeug(httpAnfrage(srv.localUrl, token), "get_agent_number", { language: "de" });
      assert.notEqual(ergebnis.isError, true, `${land}: kein Fehler`);
      assert.equal(ergebnis._meta?.[SPRACHFELD], "de", `${land}: ohne Anruf gilt die Sprache des Aufrufs`);
    }
    await pruefeAufgabenOhneSprachfeld(httpAnfrage(srv.localUrl, tokenDe));
  });

  test("ruft ChatGPT ein Widget ab, steht unsere Domain zusaetzlich in _meta.ui.domain", async () => {
    const { resources } = await httpAnfrage(srv.localUrl, tokenDe)("resources/list");
    assert.equal(resources.length, WIDGET_COUNT, "genau 4 Widgets");
    for (const { uri } of resources) {
      const { _meta: meta } = await leseVonIp(srv.localUrl, tokenDe, { uri, forwardedFor: CHATGPT_IP });
      assert.deepEqual(meta, { ...EXPECTED_META, ui: { csp: LEERE_CSP, domain: PROBE_ORIGIN } }, uri);
    }
  });

  test("ruft ein anderer Client wie Claude ein Widget ab, fehlt _meta.ui.domain", async () => {
    const { resources } = await httpAnfrage(srv.localUrl, tokenDe)("resources/list");
    assert.equal(resources.length, WIDGET_COUNT, "genau 4 Widgets");
    for (const { uri } of resources) {
      const { _meta: meta } = await leseVonIp(srv.localUrl, tokenDe, { uri, forwardedFor: CLAUDE_IP });
      assert.deepEqual(meta, EXPECTED_META, uri);
    }
  });

  test("kommt ChatGPT ueber Cloudflare, steht unsere Domain trotzdem in _meta.ui.domain", async () => {
    const { resources: [{ uri }] } = await httpAnfrage(srv.localUrl, tokenDe)("resources/list");
    const { _meta: meta } = await leseVonIp(srv.localUrl, tokenDe, {
      uri,
      forwardedFor: CLOUDFLARE_IP,
      weitereKoepfe: { "CF-Connecting-IP": CHATGPT_IP },
    });
    assert.deepEqual(meta, { ...EXPECTED_META, ui: { csp: LEERE_CSP, domain: PROBE_ORIGIN } });
  });

  test("kommt Claude ueber Cloudflare, fehlt _meta.ui.domain", async () => {
    const { resources: [{ uri }] } = await httpAnfrage(srv.localUrl, tokenDe)("resources/list");
    const { _meta: meta } = await leseVonIp(srv.localUrl, tokenDe, {
      uri,
      forwardedFor: CLOUDFLARE_IP,
      weitereKoepfe: { "CF-Connecting-IP": CLAUDE_IP },
    });
    assert.deepEqual(meta, EXPECTED_META);
  });
});

describe("Widgets mit festem Token", () => {
  let gateway;
  let srv;

  before(async () => {
    gateway = await starteGatewayAttrappe();
    srv = await starteHermesAufTestdatenbank({
      seed: seedState({}),
      env: { ...UMGEBUNG, MCP_AUTH: "token", MCP_AUTH_TOKEN: TEST_TOKEN, GATEWAY_URL: gateway.url },
    });
  });
  after(async () => {
    await srv?.stop();
    await gateway?.close();
  });

  test("mit richtigem Token kommen ueber localhost alle vier Widgets", async () => {
    pruefeWidgetInhalte(await leseDraht(httpAnfrage(srv.localUrl, TEST_TOKEN)));
  });

  test("von aussen bleibt der Zugang trotz richtigem Token gesperrt", async (t) => {
    if (!EXTERNAL_IP) return t.skip("keine externe Interface-IP");
    const res = await mcpPost(`${srv.externalUrl}/mcp`, TEST_TOKEN, { jsonrpc: "2.0", id: 2, method: "resources/list" });
    assert.equal(res.status, HTTP_FORBIDDEN);
  });

  test("ein Ergebnis nennt dem Widget die Sprache, ein Fehler nicht (HTTP)", async () => {
    await pruefeSprachfeldNurBeiErfolg(httpAnfrage(srv.localUrl, TEST_TOKEN), gateway);
  });
});

function findUiDomainHits(value, parentKey, path) {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findUiDomainHits(item, index, `${path}[${index}]`));
  }
  if (!value || typeof value !== "object") return [];
  const ownHit =
    parentKey === "ui" && Object.prototype.hasOwnProperty.call(value, "domain") ? [path] : [];
  const childHits = Object.entries(value).flatMap(([key, val]) => findUiDomainHits(val, key, `${path}.${key}`));
  return [...ownHit, ...childHits];
}

const DATA_URI_QUOTED = /url\((["'])data:[\s\S]*?\1\)/g;
const DATA_URI_BARE = /url\(data:[^)]*\)/g;
function stripDataUris(html) {
  return html.replace(DATA_URI_QUOTED, "url()").replace(DATA_URI_BARE, "url()");
}

const FORBIDDEN_LOAD_PATTERNS = [
  /https?:\/\//,
  /fetch\(/,
  /XMLHttpRequest/,
  /WebSocket/,
  /EventSource/,
  /sendBeacon/,
  /importScripts/,
  /@font-face\s*\{[^}]*url\((?!\))/,
  /@import/,
  /<iframe/,
  /<embed/,
  /<object/,
  /<link/,
  /<script[^>]*\ssrc=/,
  /window\.open\b/,
  /openExternal/,
];

function findForbiddenLoads(html) {
  const stripped = stripDataUris(html);
  return FORBIDDEN_LOAD_PATTERNS.filter((pattern) => pattern.test(stripped)).map((pattern) => pattern.source);
}

const widgetAdresse = (tool) => tool._meta.ui.resourceUri;

describe("Widgets ohne Anmeldung, ueber HTTP und stdio", () => {
  let gateway;
  let srv;
  let client;
  let wege;

  before(async () => {
    gateway = await starteGatewayAttrappe();
    srv = await starteHermesAufTestdatenbank({ seed: seedState({}), env: UMGEBUNG });
    client = await verbindeStdio({ ...UMGEBUNG, GATEWAY_URL: gateway.url }, SKYBRIDGE_CAPABILITIES);
    wege = { HTTP: httpAnfrage(srv.localUrl), stdio: stdioAnfrage(client) };
  });
  after(async () => {
    await client?.close();
    await srv?.stop();
    await gateway?.close();
  });

  test("stdio liefert einem Client mit Skybridge-Faehigkeit dieselben Werkzeuge, Ressourcen und Inhalte wie HTTP", async () => {
    const ueberHttp = await leseDraht(wege.HTTP);
    assert.ok(ueberHttp.tools.length > 0, "HTTP liefert Werkzeuge");
    assert.equal(ueberHttp.resources.length, WIDGET_COUNT, "HTTP liefert die Widgets");
    assert.deepEqual(await leseDraht(wege.stdio), ueberHttp);
  });

  for (const weg of ["HTTP", "stdio"]) {
    test(`jede Widget-Ressource hat Inhalt, mimeType, Metadaten und einen Titel (${weg})`, async () => {
      const draht = await leseDraht(wege[weg]);
      pruefeWidgetInhalte(draht);
      for (const resource of draht.resources) {
        assert.deepEqual(Object.keys(resource).sort(), ["mimeType", "name", "title", "uri"], `${resource.uri}: Felder in der Liste`);
        assert.notEqual(resource.title.trim(), "", `${resource.uri}: nicht leerer Titel`);
      }
    });

    test(`vier Werkzeuge nennen je ein eigenes Widget, ohne ui.domain und ohne Skybridge-Alias (${weg})`, async () => {
      const draht = await leseDraht(wege[weg]);
      const widgetTools = draht.tools.filter((tool) => tool._meta?.ui);
      assert.deepEqual(
        widgetTools.map(widgetAdresse).sort(),
        draht.resources.map((resource) => resource.uri).sort(),
        "jedes Widget gehoert zu genau einem Werkzeug",
      );
      assert.equal(widgetTools.length, WIDGET_COUNT);
      for (const tool of widgetTools) {
        assert.deepEqual(
          Object.keys(tool._meta).sort(),
          ["openai/toolInvocation/invoked", "openai/toolInvocation/invoking", "ui"],
          `${tool.name}: Metadaten des Werkzeugs`,
        );
        assert.deepEqual(Object.keys(tool._meta.ui), ["resourceUri"], `${tool.name}: _meta.ui nennt nur die Ressource`);
      }
      assert.equal(findUiDomainHits({ outer: [{ _meta: { ui: { domain: "x" } } }] }, null, "$").length, 1, "die Suche findet ui.domain");
      assert.deepEqual(findUiDomainHits(draht, null, "$"), [], "kein ui.domain");
      assert.equal(JSON.stringify(draht).includes("openai/outputTemplate"), false, "kein Skybridge-Alias");
    });
  }

  test("eine Skybridge-Faehigkeit bei initialize oder in der Anfrage selbst aendert ueber HTTP nichts", async () => {
    const vorher = await leseDraht(wege.HTTP);
    const init = await mcpPost(`${srv.localUrl}/mcp`, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: SKYBRIDGE_CAPABILITIES,
        clientInfo: { name: "widget-http-client", version: "0.0.0" },
      },
    });
    assert.equal(init.status, HTTP_OK, "initialize mit Skybridge-Faehigkeit wird angenommen");
    assert.deepEqual(await leseDraht(wege.HTTP), vorher, "nach initialize");
    const mitFaehigkeit = (method, params) => wege.HTTP(method, { ...params, capabilities: SKYBRIDGE_CAPABILITIES });
    assert.deepEqual(await leseDraht(mitFaehigkeit), vorher, "Faehigkeit in jeder Anfrage");
  });

  test("kein ausgeliefertes Widget laedt etwas von aussen", async () => {
    assert.ok(findForbiddenLoads('<img src="https://x.test/a.png">').length >= 1, "die Suche findet https");
    assert.ok(findForbiddenLoads('fetch("/x")').length >= 1, "die Suche findet fetch");
    assert.equal(findForbiddenLoads("@font-face{font-family:X;src:url(/x.woff2)}").length, 1, "die Suche findet eine nachgeladene Schrift");
    assert.deepEqual(findForbiddenLoads("@font-face{font-family:X;src:url(data:font/woff2;base64,AAAA)}"), [], "eine eingebettete Schrift laedt nichts");
    const { resources, reads } = await leseDraht(wege.HTTP);
    assert.equal(resources.length, WIDGET_COUNT);
    for (const { uri } of resources) assert.deepEqual(findForbiddenLoads(reads[uri][0].text), [], uri);
  });

  test("ein Ergebnis nennt dem Widget die Sprache, ein Fehler und list_action_items nicht (stdio)", async () => {
    await pruefeSprachfeldNurBeiErfolg(wege.stdio, gateway);
    gateway.antworteMit(GATEWAY_HEIL);
    await pruefeAufgabenOhneSprachfeld(wege.stdio);
  });
});

test("ohne oeffentliche Adresse nennt kein Widget eine erfundene Domain", async () => {
  const client = await verbindeStdio({ ...UMGEBUNG, PUBLIC_URL: "", RENDER_EXTERNAL_URL: "" }, {});
  try {
    const { resources, reads } = await leseDraht(stdioAnfrage(client));
    assert.equal(resources.length, WIDGET_COUNT, "genau 4 Widgets");
    for (const { uri } of resources) assert.deepEqual(reads[uri][0]._meta, { ui: { csp: LEERE_CSP } }, uri);
  } finally {
    await client.close();
  }
});

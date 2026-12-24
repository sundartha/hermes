import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  startIdp,
  seedState,
  mcpPost,
  toolCall,
  readToolResult,
  assertReauthChallenge,
  TOOL_COUNT_WITHOUT_CONSULT,
  stdioServerTransport,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { OAUTH_SCOPES } from "../../src/kundenkonto/auth.js";

const ZEITGRENZE_MS = 120_000;
const TEXT_OHNE_HERMES_KONTO =
  "No Hermes account is linked to this sign-in. Please sign in again with the account you " +
  "use for Hermes. Without a Hermes account this tool is not available.";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const MCP_WWW_AUTHENTICATE = "mcp/www_authenticate";
const CHALLENGE_PREFIX = 'Bearer resource_metadata="https://agent.test/.well-known/oauth-protected-resource"';

const INITIALIZE_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hermes-t2-05-test-client", version: "0.0.1" },
  },
};

const ERWARTETE_SECURITY_SCHEMES = [{ type: "oauth2", scopes: [...OAUTH_SCOPES] }];

const PLACE_CALL_ARGS = {
  to: "+4915112345678",
  objective: "Testtermin",
  opening_sentence: "Es geht um Folgendes: Testtermin.",
  language: "de",
};
const GUELTIGE_ARGUMENTE = {
  place_call: PLACE_CALL_ARGS,
  get_call_status: { call_id: "call_t05", language: "en" },
  get_call_result: { call_id: "call_t05", language: "en" },
  cancel_call: { call_id: "call_t05" },
  get_agent_number: { language: "en" },
  list_calls: { language: "en" },
  check_inbox: {},
  list_action_items: {},
  get_agent_status: { language: "en" },
};

const werkzeugNamen = (tools) => tools.map((tool) => tool.name).sort();

const SUB_C = "sub-mandant-c";
const NUM_C = "+4915110000091";
const OWNER_NUM = "+18643028341";

const seedTenantC = () =>
  seedState({
    tenants: [{ id: "tenant-c", status: "active", idpSubject: SUB_C }],
    numbers: [
      {
        id: "num_c",
        e164: NUM_C,
        tenantId: "tenant-c",
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
  });

async function startSpyGateway() {
  let count = 0;
  const SPY_HTTP_NOT_FOUND = 404;
  const server = http.createServer((_req, res) => {
    count += 1;
    res.writeHead(SPY_HTTP_NOT_FOUND, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "spy-not-found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    get url() {
      return `http://127.0.0.1:${server.address().port}`;
    },
    get count() {
      return count;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const oauthEnv = (idp, spy, extra = {}) => ({
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  GATEWAY_URL: spy.url,
  ...extra,
});

async function withOauthFixture(run) {
  const idp = await startIdp();
  const spy = await startSpyGateway();
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp, spy),
    seed: seedTenantC(),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    await run({ idp, spy, srv });
  } finally {
    await srv.stop();
    await spy.close();
    await idp.close();
  }
}

async function callAsUrl(srv, token, { name, args = {} }) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(name, args));
  assert.equal(res.status, HTTP_OK);
  return readToolResult(res);
}

test("T05-1 (unbekannter sub, localhost): initialize/tools/list unveraendert, place_call -> Challenge, Spion 0, kein Anruf im Store", { timeout: ZEITGRENZE_MS }, async (t) => {
  await withOauthFixture(async ({ idp, spy, srv }) => {
    const ghostToken = await idp.sign({ sub: "sub-unbekannt-t05" });
    const realToken = await idp.sign({ sub: SUB_C });

    const initRes = await mcpPost(`${srv.localUrl}/mcp`, ghostToken, INITIALIZE_BODY);
    assert.equal(initRes.status, HTTP_OK);
    const initResult = await readToolResult(initRes);
    assert.ok(initResult.serverInfo);

    const listRes = await mcpPost(`${srv.localUrl}/mcp`, ghostToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    assert.equal(listRes.status, HTTP_OK);
    const ghostTools = (await readToolResult(listRes)).tools;
    const realListRes = await mcpPost(`${srv.localUrl}/mcp`, realToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const realTools = (await readToolResult(realListRes)).tools;
    assert.deepEqual(werkzeugNamen(ghostTools), werkzeugNamen(realTools), "dieselben Werkzeuge wie mit Hermes-Konto");
    assert.ok(ghostTools.length > 0, "die Tool-Liste ist NICHT leer (sichtbar, nur der Aufruf ist gesperrt)");
    for (const toolDesc of ghostTools) {
      assert.deepEqual(toolDesc.securitySchemes, ERWARTETE_SECURITY_SCHEMES, toolDesc.name);
    }

    const callRes = await mcpPost(
      `${srv.localUrl}/mcp`,
      ghostToken,
      toolCall("place_call", PLACE_CALL_ARGS),
    );
    assert.equal(callRes.status, HTTP_OK);
    const result = await readToolResult(callRes);
    assertReauthChallenge(result);
    assert.deepEqual(
      result.content,
      [{ type: "text", text: TEXT_OHNE_HERMES_KONTO }],
      "genau der englische Hinweis, ohne Link und ohne Auskunft ueber Mandanten",
    );
    assert.ok(!JSON.stringify(result).includes(OWNER_NUM), "NIE die Owner-Nummer");

    assert.equal(spy.count, 0, "der Stub ruft NIE den internen REST-Hop");
    assert.equal((await srv.leseSpeicher()).calls.length, 0, "kein neuer Anruf im Store");
    await srv.warteBis(t, () => /\[audit\] auth_failed .*path=\/mcp grund=kein_tenant/.test(srv.stdout));
    assert.ok(!/requestedBy=owner/.test(srv.stdout));
  });
});

test("T05-2 (verifiziertes Token OHNE sub): place_call und get_agent_number -> Challenge, Spion 0", async () => {
  await withOauthFixture(async ({ idp, spy, srv }) => {
    const noSubToken = await idp.sign({ email: "ghost@team.test" }, { noSubject: true });
    for (const [name, args] of [
      ["place_call", PLACE_CALL_ARGS],
      ["get_agent_number", { language: "en" }],
    ]) {
      const result = await callAsUrl(srv, noSubToken, { name, args });
      assertReauthChallenge(result);
    }
    assert.equal(spy.count, 0);
  });
});

test("T05-3 (jedes Werkzeug): ohne Hermes-Konto antwortet jedes gelistete Werkzeug mit demselben Hinweis und derselben Challenge, Spion 0", async () => {
  await withOauthFixture(async ({ idp, spy, srv }) => {
    const ghostToken = await idp.sign({ sub: "sub-unbekannt-t05-3" });
    const listRes = await mcpPost(`${srv.localUrl}/mcp`, ghostToken, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const namen = werkzeugNamen((await readToolResult(listRes)).tools);
    assert.deepEqual(
      namen,
      Object.keys(GUELTIGE_ARGUMENTE).sort(),
      "jedes gelistete Werkzeug braucht gueltige Argumente in GUELTIGE_ARGUMENTE, sonst bleibt es hier ungeprueft",
    );

    const ergebnisse = new Map();
    for (const name of namen) {
      ergebnisse.set(name, await callAsUrl(srv, ghostToken, { name, args: GUELTIGE_ARGUMENTE[name] }));
    }
    const erwartet = ergebnisse.get("place_call");
    assertReauthChallenge(erwartet);
    for (const [name, ergebnis] of ergebnisse) {
      assert.deepEqual(ergebnis, erwartet, `${name}: dieselbe Antwort wie place_call`);
    }
    assert.equal(spy.count, 0, "kein Werkzeug ruft den internen REST-Hop");
    assert.equal((await srv.leseSpeicher()).calls.length, 0, "kein Anruf im Speicher");
  });
});

test("T05-4 POSITIV-KONTROLLE: Mandant C (echtes Token) -> get_agent_number erreicht den echten Handler, Spion >= 1, KEINE Challenge", async () => {
  await withOauthFixture(async ({ idp, spy, srv }) => {
    const realToken = await idp.sign({ sub: SUB_C });
    const result = await callAsUrl(srv, realToken, { name: "get_agent_number", args: { language: "en" } });
    assert.equal(result._meta?.[MCP_WWW_AUTHENTICATE], undefined, "kein Challenge-Feld im echten Ergebnis");
    assert.ok(spy.count >= 1, "der echte Handler ruft den internen REST-Hop auf - sonst beweist Spion=0 nichts");
  });
});

test("T05-5: dieselben resource_metadata/scope-Parameter wie der HTTP-401-Header", async () => {
  await withOauthFixture(async ({ idp, srv }) => {
    const ghostToken = await idp.sign({ sub: "sub-unbekannt-t05-5" });
    const challengeResult = await callAsUrl(srv, ghostToken, { name: "get_agent_number", args: { language: "en" } });
    const challenge = challengeResult._meta[MCP_WWW_AUTHENTICATE][0];

    const noTokenRes = await mcpPost(`${srv.localUrl}/mcp`, null);
    assert.equal(noTokenRes.status, HTTP_UNAUTHORIZED);
    const header = noTokenRes.headers.get("www-authenticate");

    const paramOf = (str, key) => str.match(new RegExp(`${key}="([^"]*)"`))?.[1];
    assert.equal(paramOf(challenge, "resource_metadata"), paramOf(header, "resource_metadata"));
    assert.equal(paramOf(challenge, "scope"), paramOf(header, "scope"));
  });
});

test("T05-6: Token-Modus unveraendert - HTTP 403, kein mcp/www_authenticate im Body", async () => {
  const srv = await starteHermesAufPglite({
    env: { MCP_AUTH: "token", MCP_AUTH_TOKEN: "tok-t05-6" },
    seed: seedTenantC(),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const res = await mcpPost(`${srv.externalUrl || srv.localUrl}/mcp`, "tok-t05-6", toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_FORBIDDEN);
    const body = await res.json();
    assert.deepEqual(body, { error: "no_tenant_linked" });
    assert.ok(!JSON.stringify(body).includes("www_authenticate"));
  } finally {
    await srv.stop();
  }
});

test("T05-7: Legacy-Modus unveraendert - 401 ohne resource_metadata, kein JSON-RPC-Ergebnis", async () => {
  const srv = await starteHermesAufPglite({
    env: { MCP_AUTH: "" },
    seed: seedTenantC(),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const res = await mcpPost(`${srv.externalUrl || srv.localUrl}/mcp`, null, toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_UNAUTHORIZED);
    const header = res.headers.get("www-authenticate") || "";
    assert.ok(header.startsWith('Bearer error="invalid_token"'));
    assert.ok(!header.includes("resource_metadata"));
    const body = await res.json();
    assert.ok(!("jsonrpc" in body), "kein JSON-RPC-Ergebnis, nur der Auth-Fehler");
  } finally {
    await srv.stop();
  }
});

test("T05-8: stdio unveraendert - echter Handler laeuft, KEINE Challenge, tools/list = TOOL_COUNT_WITHOUT_CONSULT", async () => {
  const spy = await startSpyGateway();
  const { transport } = stdioServerTransport({ GATEWAY_URL: spy.url });
  const client = new Client({ name: "hermes-t2-05-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    const list = await client.listTools();
    assert.equal(list.tools.length, TOOL_COUNT_WITHOUT_CONSULT);
    const result = await client.callTool({ name: "get_agent_number", arguments: { language: "en" } });
    assert.equal(result._meta?.[MCP_WWW_AUTHENTICATE], undefined);
    assert.ok(spy.count >= 1, "stdio ruft den echten Handler auf, nie den Stub");
  } finally {
    await client.close();
    await spy.close();
  }
});

test("T05-9: ungueltiges Token (falsche Signatur) -> weiterhin HTTP 401 mit oauth-Challenge, kein Tool-Ergebnis", async () => {
  await withOauthFixture(async ({ idp, srv }) => {
    const badToken = await idp.sign({ sub: SUB_C }, { key: idp.wrongKey });
    const res = await mcpPost(`${srv.localUrl}/mcp`, badToken, toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_UNAUTHORIZED);
    const header = res.headers.get("www-authenticate") || "";
    assert.ok(header.startsWith(CHALLENGE_PREFIX));
    const body = await res.json();
    assert.ok(!("jsonrpc" in body), "kein JSON-RPC-Ergebnis bei ungueltiger Signatur");
  });
});

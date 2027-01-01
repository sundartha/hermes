import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startIdp, mcpPost as post, readToolResult, MCP_AUDIENCE as AUDIENCE } from "../helpers.js";
import { OAUTH_SCOPES, ENFORCED_OAUTH_SCOPES } from "../../src/kundenkonto/auth.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const TOOLS_LIST_BODY = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const SCOPE_PARAM = "openid email offline_access";
const EXPECTED_CHALLENGE_401 =
  'Bearer resource_metadata="https://agent.test/.well-known/oauth-protected-resource", ' +
  `scope="${SCOPE_PARAM}", error="invalid_token", error_description="Kein Token"`;

const aufraeumen = [];
let idp;
let oauthHermes;
let tokenHermes;

async function starte(env) {
  const start = starteHermesAufTestdatenbank({ env });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  return start;
}

before(async () => {
  idp = await startIdp();
  aufraeumen.push(() => idp.close());
  [oauthHermes, tokenHermes] = await Promise.all([
    starte({ MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, OAUTH_AUDIENCE: AUDIENCE, OWNER_IDP_SUBJECT: "user-1" }),
    starte({ MCP_AUTH: "token", MCP_AUTH_TOKEN: "geheim" }),
  ]);
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

test("OpenAI-T2-23-A1: PRM traegt scopes_supported nur mit Authorization-Server", async () => {
  const srv = oauthHermes;
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const res = await abrufMitFrist(`${srv.localUrl}${path}`);
    const doc = await res.json();
    assert.deepEqual(doc.scopes_supported, [...OAUTH_SCOPES], path);
  }
});

test("OpenAI-T2-23-A2: PRM ohne Authorization-Server hat kein scopes_supported-Feld", async () => {
  const srv = tokenHermes;
  const res = await abrufMitFrist(`${srv.localUrl}/.well-known/oauth-protected-resource`);
  const doc = await res.json();
  assert.deepEqual(doc.authorization_servers, []);
  assert.equal("scopes_supported" in doc, false);
});

test("OpenAI-T2-23-A3: oauth-401-Challenge traegt scope= (kein Token, Muell-Token)", async () => {
  const srv = oauthHermes;
  const ohneToken = await post(`${srv.localUrl}/mcp`, "", TOOLS_LIST_BODY);
  assert.equal(ohneToken.status, HTTP_UNAUTHORIZED);
  assert.equal(ohneToken.headers.get("www-authenticate"), EXPECTED_CHALLENGE_401);

  const muellToken = await post(`${srv.localUrl}/mcp`, "muell", TOOLS_LIST_BODY);
  assert.equal(muellToken.status, HTTP_UNAUTHORIZED);
  const wa = muellToken.headers.get("www-authenticate") || "";
  assert.match(wa, /resource_metadata="https:\/\/agent\.test\/\.well-known\/oauth-protected-resource"/);
  assert.match(wa, new RegExp(`scope="${SCOPE_PARAM}"`));
});

test("OpenAI-T2-23-A5: securitySchemes traegt S auf jedem Werkzeug (HTTP, echter tools/list)", async () => {
  const srv = oauthHermes;
  const token = await idp.sign({ email: "t2-23-a5@team.test" });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_OK);
  const result = await readToolResult(res);
  assert.ok(result.tools.length > 0);
  for (const tool of result.tools) {
    assert.deepEqual(tool.securitySchemes, [{ type: "oauth2", scopes: [...OAUTH_SCOPES] }], tool.name);
  }
});

const HTTP_FORBIDDEN = 403;
const NUR_ERZWUNGENE_SCOPES = ENFORCED_OAUTH_SCOPES.join(" ");
const SCOPE_OHNE_ERZWUNGENES_ELEMENT = "openid";

function assertInsufficientScopeChallenge(wa) {
  assert.match(wa, /^Bearer /);
  assert.match(wa, /error="insufficient_scope"/);
  assert.match(wa, new RegExp(`scope="${SCOPE_PARAM}"`));
  assert.match(wa, /resource_metadata="https:\/\/agent\.test\/\.well-known\/oauth-protected-resource"/);
}

const MIN_LEAK_SEGMENT_LEN = 16;

async function assertAuditLoggedWithoutTokenLeak(t, srv, { token, email, logVorher }) {
  await srv.warteBis(t, () => srv.stdout.slice(logVorher).includes("grund=insufficient_scope"));
  for (const segment of token.split(".")) {
    if (segment.length < MIN_LEAK_SEGMENT_LEN) continue;
    assert.equal(srv.stdout.includes(segment), false, "Token-Segment darf nicht im Audit-Log stehen");
  }
  assert.equal(srv.stdout.includes(email), false, "Claim-Email darf nicht im Audit-Log stehen");
}

test("OpenAI-T2-23-B1: Token mit vollstaendigem scope-String -> 200", async () => {
  const srv = oauthHermes;
  const token = await idp.sign({ email: "t2-23-b1@team.test", scope: SCOPE_PARAM });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_OK);
});

test("OpenAI-T2-23-B2: Token mit vollstaendigem scp-Array -> 200", async () => {
  const srv = oauthHermes;
  const token = await idp.sign({ email: "t2-23-b2@team.test", scope: null, scp: [...OAUTH_SCOPES] });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_OK);
});

test("OpenAI-T2-23-B3: Token mit erzwungenen Scopes ohne offline_access -> 200 (Grant-Scope wird nicht erzwungen)", async () => {
  const srv = oauthHermes;
  const token = await idp.sign({ email: "t2-23-b3@team.test", scope: NUR_ERZWUNGENE_SCOPES });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(
    res.status,
    HTTP_OK,
    "ein Access-Token ohne offline_access ist spec-konform und darf nicht an einem Grant-Scope scheitern",
  );
});

test("OpenAI-T2-23-B3b: Token ohne ein erzwungenes Element (email fehlt) -> 403 insufficient_scope", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = oauthHermes;
  const logVorher = srv.stdout.length;
  const email = "t2-23-b3b@team.test";
  const token = await idp.sign({ email, scope: SCOPE_OHNE_ERZWUNGENES_ELEMENT });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_FORBIDDEN);
  assertInsufficientScopeChallenge(res.headers.get("www-authenticate") || "");
  const body = await res.json();
  assert.equal(body.jsonrpc, undefined, "kein jsonrpc-Feld - kein Tool-Aufruf durchgelassen");
  await assertAuditLoggedWithoutTokenLeak(t, srv, { token, email, logVorher });
});

test("OpenAI-T2-23-B4: Token ganz ohne scope/scp -> 403 insufficient_scope (fail-closed, erzwungene Menge nicht leer)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = oauthHermes;
  const logVorher = srv.stdout.length;
  const email = "t2-23-b4@team.test";
  const token = await idp.sign({ email, scope: null });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_FORBIDDEN);
  assertInsufficientScopeChallenge(res.headers.get("www-authenticate") || "");
  const body = await res.json();
  assert.equal(body.jsonrpc, undefined, "kein jsonrpc-Feld - kein Tool-Aufruf durchgelassen");
  await assertAuditLoggedWithoutTokenLeak(t, srv, { token, email, logVorher });
});

for (const { fall, angaben, status } of [
  { fall: "scp als Text mit allen Scopes", angaben: { scope: null, scp: "openid email" }, status: HTTP_OK },
  { fall: "leerem scope und scp als Text mit allen Scopes", angaben: { scope: " ", scp: "openid email" }, status: HTTP_OK },
  { fall: "leerem scope und scp als Liste mit allen Scopes", angaben: { scope: "", scp: ["openid", "email"] }, status: HTTP_OK },
  { fall: "scp als Text ohne email", angaben: { scope: null, scp: "openid" }, status: HTTP_FORBIDDEN },
  { fall: "scp als Liste ohne email", angaben: { scope: null, scp: ["openid"] }, status: HTTP_FORBIDDEN },
  { fall: "scope ohne email, auch wenn scp alle Scopes nennt,", angaben: { scope: "openid", scp: ["openid", "email"] }, status: HTTP_FORBIDDEN },
]) {
  test(`Ein Token mit ${fall} bekommt an /mcp ${status}`, async () => {
    const res = await post(`${oauthHermes.localUrl}/mcp`, await idp.sign(angaben), TOOLS_LIST_BODY);
    assert.equal(res.status, status);
  });
}

import test from "node:test";
import assert from "node:assert/strict";
import {
  startIdp,
  mcpPost,
  toolCall,
  readToolResult,
  seedState,
  assertReauthChallenge,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { hashEmail } from "../../src/util.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const ZEITGRENZE_MS = 120_000;

const OWNER_SUB = "owner-sub-1";
const OWNER_NUM = "+18643028341";
const HTTP_OK = 200;

const oauthEnv = (idp, extra = {}) => ({
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  MULTI_TENANT: "true",
  OWNER_IDP_SUBJECT: OWNER_SUB,
  ...extra,
});

async function myNumberOver(srv, token) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
  assert.notEqual(res.status, 401, "gueltiges Token muss akzeptiert werden");
  return (await readToolResult(res)).structuredContent.number;
}

test("AM6: geseedeter Owner-sub -> Gateway-Tenant=owner (auch mit email-Claim)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const token = await idp.sign({ sub: OWNER_SUB, email: "owner@team.test" });
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
    assert.notEqual(res.status, 401);
    await srv.warteBis(t, () => new RegExp(`\\[mcp\\] ${hashEmail("owner@team.test")} tenant=${BOOTSTRAP_TENANT_ID}`).test(srv.stdout));
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("AM6 e2e: Owner-Token MIT email -> get_agent_number traegt die aktive Nummer (honest-green)", async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const token = await idp.sign({ sub: OWNER_SUB, email: "owner@team.test" });
    assert.equal(await myNumberOver(srv, token), OWNER_NUM);
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("AM6 T2-05: unbekannter sub -> Tool-Fehler mit Re-Auth-Challenge, kein echter Tool-Zugriff", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const token = await idp.sign({ sub: "fremd-sub", email: "fremd@team.test" });
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_OK);
    const result = await readToolResult(res);
    assertReauthChallenge(result);
    assert.ok(!JSON.stringify(result).includes(OWNER_NUM), "NIE die Owner-Nummer");
    await srv.warteBis(t, () => /\[audit\] auth_failed .*path=\/mcp grund=kein_tenant/.test(srv.stdout));
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("AM6 T2-05: verifiziertes Token OHNE sub -> Tool-Fehler mit Re-Auth-Challenge, NIE Owner", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp),
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const token = await idp.sign({ email: "evil@attacker.test" }, { noSubject: true });
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_OK);
    const result = await readToolResult(res);
    assertReauthChallenge(result);
    assert.ok(!JSON.stringify(result).includes(OWNER_NUM), "NIE die Owner-Nummer");
    await srv.warteBis(t, () => /\[audit\] auth_failed .*path=\/mcp grund=kein_tenant/.test(srv.stdout));
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("AM6 set-if-absent: bestehende idpSubject-Bindung gewinnt gegen OWNER_IDP_SUBJECT", async () => {
  const idp = await startIdp();
  const seed = seedState({
    tenants: [
      {
        id: BOOTSTRAP_TENANT_ID,
        status: "active",
        ownerName: "Jonas Beispiel",
        idpSubject: "bound-sub",
      },
    ],
  });
  const srv = await starteHermesAufPglite({
    env: oauthEnv(idp, { OWNER_IDP_SUBJECT: "other-sub" }),
    seed,
    ownerNumber: { e164: OWNER_NUM, provider: "telnyx" },
  });
  try {
    const boundTok = await idp.sign({ sub: "bound-sub" });
    assert.equal(await myNumberOver(srv, boundTok), OWNER_NUM, "bestehende Bindung loest auf");
    const envTok = await idp.sign({ sub: "other-sub" });
    const res = await mcpPost(`${srv.localUrl}/mcp`, envTok, toolCall("get_agent_number", { language: "en" }));
    assert.equal(res.status, HTTP_OK, "abweichendes OWNER_IDP_SUBJECT wurde NICHT gebunden (set-if-absent No-Op)");
    assertReauthChallenge(await readToolResult(res));
  } finally {
    await srv.stop();
    await idp.close();
  }
});

import test, { after as nachAllenFaellen } from "node:test";
import assert from "node:assert/strict";
import {
  EL_OUTBOUND_BOOT_ENV,
  startIdp,
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
  assertReauthChallenge,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { anrufOhneMandantAbgelehnt, anrufMitMandantAnlegen } from "../helpers/anruf-ohne-mandant.js";

const TENANT_A = "t_a",
  TENANT_B = "t_b";
const SUB_A = "sub-a",
  SUB_B = "sub-b",
  SUB_GHOST = "sub-ohne-tenant";
const NUM_A = "+4915110000001",
  NUM_B = "+4915110000002";
const PRIV_A = "+491713920012",
  PRIV_B = "+491713920013";
const HTTP_OK = 200,
  HTTP_UNAUTHORIZED = 401,
  HTTP_NOT_FOUND = 404;

const activeNumber = (id, e164, tenantId) =>
  vorspannSeedNummer({ tenantId, nummer: e164, id, registrierung: `phnum_h2t2_${id}` });

function seedTwoTenants({ calls = [] } = {}) {
  const callA = seedCall({ id: "call_a", twilioSid: "CAa", tenantId: TENANT_A, status: "completed" });
  const callB = seedCall({ id: "call_b", twilioSid: "CAb", tenantId: TENANT_B, status: "completed" });
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: TENANT_A,
        status: "active",
        idpSubject: SUB_A,
        ownerName: "Alice A",
        kycLevel: "card",
        privateNumber: PRIV_A,
        ...kontingentSaat(),
      },
      {
        id: TENANT_B,
        status: "active",
        idpSubject: SUB_B,
        ownerName: "Bob B",
        kycLevel: "card",
        privateNumber: PRIV_B,
        ...kontingentSaat(),
      },
    ],
    numbers: [activeNumber("num_a", NUM_A, TENANT_A), activeNumber("num_b", NUM_B, TENANT_B)],
    profiles: { [TENANT_A]: { maxCallsPerHour: null }, [TENANT_B]: { maxCallsPerHour: null } },
    calls: [callA, callB, ...calls],
  });
}

async function getAs(srv, idpSub, pfad) {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    headers: idpSub ? { "X-Internal-Identity": idpSub } : {},
  });
  const body = res.status === HTTP_OK ? await res.json() : await res.json().catch(() => null);
  return { status: res.status, body };
}
const ids = (list) => list.map((item) => item.id);

const gemeinsameStarts = new Map();
function gemeinsamerStart(schluessel, starten) {
  if (!gemeinsameStarts.has(schluessel)) gemeinsameStarts.set(schluessel, starten());
  return gemeinsameStarts.get(schluessel);
}
nachAllenFaellen(async () => {
  const gestartet = await Promise.allSettled(gemeinsameStarts.values());
  for (const ergebnis of gestartet) if (ergebnis.status === "fulfilled") await ergebnis.value.stop();
});
const lesenderStartAB = () => gemeinsamerStart("lesend A B", () => starteHermesAufPglite({ seed: seedTwoTenants() }));

test("E4-10: /api/state ist tenant-gescoped, OHNE MULTI_TENANT gesetzt zu haben", async () => {
  const srv = await lesenderStartAB();
  const { body: bodyA } = await getAs(srv, SUB_A, "/api/state");
  const { body: bodyB } = await getAs(srv, SUB_B, "/api/state");
  assert.ok(ids(bodyA.calls).includes("call_a"), "A sieht den eigenen Call");
  assert.ok(!ids(bodyA.calls).includes("call_b"), "A sieht den B-Call NICHT");
  assert.ok(ids(bodyB.calls).includes("call_b"), "B sieht den eigenen Call");
  assert.ok(!ids(bodyB.calls).includes("call_a"), "B sieht den A-Call NICHT");
});

test("E4-11: Legacy-Call ohne tenantId gehoert niemandem, Postgres lehnt ihn ab", async () => {
  const srv = await starteHermesAufPglite({ seed: seedTwoTenants() });
  try {
    await anrufOhneMandantAbgelehnt(srv, "call_legacy");
    for (const sub of [SUB_A, SUB_B]) {
      const { body } = await getAs(srv, sub, "/api/state");
      assert.ok(!ids(body.calls).includes("call_legacy"), `${sub} sieht den Legacy-Call NICHT`);
    }
    const res = await getAs(srv, SUB_A, "/api/calls/call_legacy");
    assert.equal(res.status, HTTP_NOT_FOUND);
    await anrufMitMandantAnlegen(srv, { id: "call_legacy_mit_mandant", tenantId: TENANT_B });
    const { body: bodyA } = await getAs(srv, SUB_A, "/api/state");
    assert.ok(!ids(bodyA.calls).includes("call_legacy_mit_mandant"), "A sieht den Anruf von B NICHT");
    assert.equal((await getAs(srv, SUB_A, "/api/calls/call_legacy_mit_mandant")).status, HTTP_NOT_FOUND);
  } finally {
    await srv.stop();
  }
});

test("E4-12: verifizierte, aber unbekannte Identitaet -> 200 mit leeren Listen (A5, gepinnt)", async () => {
  const srv = await starteHermesAufPglite({ seed: seedTwoTenants() });
  try {
    const { status, body } = await getAs(srv, SUB_GHOST, "/api/state");
    assert.equal(status, HTTP_OK);
    assert.equal(body.calls.length, 0);
    assert.equal(body.actionItems.length, 0);
    assert.equal(body.notifications.length, 0);
  } finally {
    await srv.stop();
  }
});

test("E4-13: GET /api/calls/:id auf einen fremden Call -> 404 (beide id-Achsen)", async () => {
  const srv = await lesenderStartAB();
  const byId = await getAs(srv, SUB_A, "/api/calls/call_b");
  assert.equal(byId.status, HTTP_NOT_FOUND);
  const bySid = await getAs(srv, SUB_A, "/api/calls/CAb");
  assert.equal(bySid.status, HTTP_NOT_FOUND);
});

test("E4-14: GET /api/calls/:id/consult auf einen fremden Call -> 404", async () => {
  const srv = await lesenderStartAB();
  const res = await getAs(srv, SUB_A, "/api/calls/call_b/consult");
  assert.equal(res.status, HTTP_NOT_FOUND);
});

test("E4-15: POST /api/calls/:id/consult/answer auf einen fremden Call -> 404, keine Aenderung", async () => {
  const srv = await lesenderStartAB();
  const before = (await srv.leseSpeicher()).calls.find((call) => call.id === "call_b");
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls/call_b/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": SUB_A },
    body: JSON.stringify({ event_id: "evt_1", answers: ["x"] }),
  });
  assert.equal(res.status, HTTP_NOT_FOUND);
  const after = (await srv.leseSpeicher()).calls.find((call) => call.id === "call_b");
  assert.equal(JSON.stringify(after), JSON.stringify(before), "der B-Call bleibt unveraendert");
});

test("E4-16: POST /api/calls/:id/cancel auf einen fremden Call -> 404, Status bleibt aktiv", async () => {
  const active = seedCall({ id: "call_b_active", tenantId: TENANT_B, status: "active" });
  const srv = await starteHermesAufPglite({ seed: seedTwoTenants({ calls: [active] }) });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/call_b_active/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": SUB_A },
    });
    assert.equal(res.status, HTTP_NOT_FOUND);
    const after = (await srv.leseSpeicher()).calls.find((call) => call.id === "call_b_active");
    assert.equal(after.status, "active", "der B-Call laeuft unveraendert weiter");
  } finally {
    await srv.stop();
  }
});

test("E4-19: Request ohne X-Internal-Identity ueber den Loopback -> Betreiber-Kanal unveraendert", async () => {
  const srv = await lesenderStartAB();
  const { status, body } = await getAs(srv, null, "/api/state");
  assert.equal(status, HTTP_OK);
  assert.ok(!ids(body.calls).includes("call_a"), "der Betreiber-Kanal sieht NICHT den A-Call");
  assert.ok(!ids(body.calls).includes("call_b"), "der Betreiber-Kanal sieht NICHT den B-Call");
});

const oauthEnv = (idp) => ({ MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer });

test("E4-17: /mcp, gueltiges Token OHNE Tenant-Zuordnung -> Tool-Liste sichtbar, Aufruf gesperrt", async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({ env: oauthEnv(idp), seed: seedTwoTenants() });
  try {
    const token = await idp.sign({ sub: SUB_GHOST });
    const listRes = await mcpPost(`${srv.localUrl}/mcp`, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    assert.equal(listRes.status, HTTP_OK);
    const listResult = await readToolResult(listRes);
    assert.ok(Array.isArray(listResult.tools) && listResult.tools.length > 0);
    const callRes = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
    assert.equal(callRes.status, HTTP_OK);
    const result = await readToolResult(callRes);
    assertReauthChallenge(result);
    assert.ok(!JSON.stringify(result).includes(NUM_A), "NIE die Nummer eines fremden Mandanten");
    assert.ok(!JSON.stringify(result).includes(NUM_B), "NIE die Nummer eines fremden Mandanten");
  } finally {
    await srv.stop();
    await idp.close();
  }
});

async function startOAuthMitA() {
  const idp = await startIdp();
  try {
    const srv = await starteHermesAufPglite({ env: oauthEnv(idp), seed: seedTwoTenants() });
    return { srv, idp, stop: async () => (await srv.stop(), await idp.close()) };
  } catch (fehler) {
    await idp.close();
    throw fehler;
  }
}
const oauthStartA = () => gemeinsamerStart("oauth A und ohne Token", startOAuthMitA);

test("E4-18: /mcp, gueltiges Token MIT Tenant-Zuordnung -> 200, Tool-Liste nicht leer (Positiv-Kontrolle)", async () => {
  const { srv, idp } = await oauthStartA();
  const token = await idp.sign({ sub: SUB_A });
  const res = await mcpPost(`${srv.localUrl}/mcp`, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(res.status, HTTP_OK);
  const text = await res.text();
  assert.ok(text.includes("tools"), "die Tool-Liste ist Teil der Antwort");
});

test("E4-18b: /mcp ohne Token -> 401 mit WWW-Authenticate (Torschluss sitzt HINTER mcpAuth)", async () => {
  const { srv } = await oauthStartA();
  const res = await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(res.status, HTTP_UNAUTHORIZED);
  assert.ok(res.headers.get("www-authenticate"), "WWW-Authenticate-Header bleibt gesetzt");
});

const CALL_ENV = { ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID, TENANT_A, TENANT_B]), ...EL_OUTBOUND_BOOT_ENV };
const ALLOWLIST_A = { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: TENANT_A };

async function placeCallAndRead({ env = {}, identity = null, to }) {
  const srv = await starteHermesAufPglite({ env: { ...CALL_ENV, ...env }, seed: seedTwoTenants() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(identity ? { "X-Internal-Identity": identity } : {}),
      },
      body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
    });
    assert.equal(res.status, HTTP_OK);
    const { callId } = await res.json();
    return (await srv.leseSpeicher()).calls.find((call) => call.id === callId);
  } finally {
    await srv.stop();
  }
}

test("E4-20: Richtung A - Tenant A ruft die eigene hinterlegte Nummer an -> calleeIsOwner true", async () => {
  const call = await placeCallAndRead({ env: ALLOWLIST_A, identity: SUB_A, to: PRIV_A });
  assert.strictEqual(call.calleeIsOwner, true);
  assert.equal(call.tenantId, TENANT_A, "die ECHTE tenantId wurde aufgeloest, nicht der Bootstrap-Tenant");
});

test("E4-21: Richtung B - Tenant B ruft die eigene hinterlegte Nummer an -> calleeIsOwner false (kein Fremd-Grant)", async () => {
  const call = await placeCallAndRead({ env: ALLOWLIST_A, identity: SUB_B, to: PRIV_B });
  assert.strictEqual(call.calleeIsOwner, false);
  assert.equal(call.tenantId, TENANT_B);
});

test("E4-22: Richtung B - Tenant B ruft die hinterlegte Nummer von A an -> calleeIsOwner false", async () => {
  const call = await placeCallAndRead({ env: ALLOWLIST_A, identity: SUB_B, to: PRIV_A });
  assert.strictEqual(call.calleeIsOwner, false);
});

test("E4-23: Diagnose-Retention folgt der echten Tenant-Achse, nicht der Allowlist", async () => {
  const call = await placeCallAndRead({
    env: { ...ALLOWLIST_A, DIAGNOSTIC_RETENTION_DAYS: "7" },
    identity: SUB_B,
    to: PRIV_B,
  });
  assert.strictEqual(call.diagnostic, true);
  assert.equal(call.tenantId, TENANT_B);
  assert.strictEqual(call.calleeIsOwner, false);
});

test("E4-24: der Bootstrap-Tenant erbt die Ausnahme NICHT (identitaetsloser Anrufer)", async () => {
  const call = await placeCallAndRead({ env: ALLOWLIST_A, identity: null, to: PRIV_A });
  assert.equal(call.tenantId, BOOTSTRAP_TENANT_ID);
  assert.strictEqual(call.calleeIsOwner, false);
});

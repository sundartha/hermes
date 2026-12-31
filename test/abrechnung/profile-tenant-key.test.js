import test from "node:test";
import assert from "node:assert/strict";
import { startIdp, mcpPost, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank, makePgTestStore } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const STUNDENLIMIT_ERREICHT = "The hourly limit for outbound calls has been reached";

const oauthEnv = (idp, extra = {}) => ({
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  MULTI_TENANT: "true",
  ALLOWED_COUNTRY_CODES: "*",
  ...extra,
});

test("(b) Ruft der Betreiber über place_call an, entsteht der Anruf und kein Stundenlimit sperrt ihn", { timeout: ZEITGRENZE_MS }, async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: oauthEnv(idp, { OWNER_IDP_SUBJECT: "owner-sub" }),
  });
  try {
    const token = await idp.sign({ sub: "owner-sub" });
    const placeCallArgs = { to: "+4915123123202", objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", placeCallArgs));
    const antwort = await res.text();
    const { rows } = await srv.sql("SELECT to_e164, direction FROM call");

    assert.ok(!antwort.includes(STUNDENLIMIT_ERREICHT), `die Antwort nennt kein Stundenlimit, bekommen: ${antwort}`);
    assert.deepEqual(rows, [{ to_e164: "+4915123123202", direction: "outbound" }], "genau ein Anruf an die gewünschte Nummer");
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("(d) setProfile/resolveProfile trennen per tenantId (Map-Trennung)", async () => {
  const { store } = await makePgTestStore();
  await store.setProfile("t_a", { unrestricted: true });
  await store.setProfile("t_b", { maxCallsPerHour: 1 });
  assert.equal((await store.resolveProfile("t_a")).unrestricted, true);
  assert.equal((await store.resolveProfile("t_b")).unrestricted, false, "t_b erbt DEFAULT (kein t_a-Leck)");
  assert.notEqual((await store.resolveProfile("t_a")).maxCallsPerHour, 1, "t_a traegt nicht t_b's Limit");
});

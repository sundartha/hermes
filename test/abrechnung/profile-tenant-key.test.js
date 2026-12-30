import test from "node:test";
import assert from "node:assert/strict";
import { seedState, startIdp, mcpPost, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank, makePgTestStore } from "../pg-helpers.js";
import { maskNumber } from "../../src/utils/eingang.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";

const ZEITGRENZE_MS = 120_000;

const sternImMuster = (text) => text.replace(/\*/g, "\\*");
const oauthEnv = (idp, extra = {}) => ({
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  MULTI_TENANT: "true",
  ALLOWED_COUNTRY_CODES: "*",
  ...extra,
});

function subscriberTenant(id, idpSubject) {
  return {
    id,
    status: "active",
    idpSubject,
    ownerName: `${id} Tester`,
    kycLevel: KYC_LEVEL.CARD,
  };
}

test("(a) Subscriber sub-only passiert das Profil-Gate -> keine_tenant_nummer, NICHT stundenlimit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: oauthEnv(idp),
    seed: seedState({
      tenants: [subscriberTenant("t_sub", "sub-sub")],
      profiles: { t_sub: planProfileFor("business") },
    }),
  });
  try {
    const token = await idp.sign({ sub: "sub-sub" });
    const placeCallArgs = { to: "+4915123123201", objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", placeCallArgs));
    assert.notEqual(res.status, 401);
    const auditZeile = new RegExp(
      `\\[audit\\] place_call_denied ip=\\S+ to=${sternImMuster(maskNumber("+4915123123201"))} grund=keine_tenant_nummer tenant=t_sub`,
    );
    await srv.warteBis(t, () => auditZeile.test(srv.stdout));
    assert.equal(srv.stdout.includes("4915123123201"), false);
    assert.ok(
      !/grund=stundenlimit/.test(srv.stdout),
      "Profil-Gate darf NICHT am stundenlimit blocken (Go-live-Bug)",
    );
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("(b) Owner sub-only nicht per Stundenlimit gesperrt (R2-Regressionsriegel)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: oauthEnv(idp, { OWNER_IDP_SUBJECT: "owner-sub" }),
  });
  try {
    const token = await idp.sign({ sub: "owner-sub" });
    const placeCallArgs = { to: "+4915123123202", objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", placeCallArgs));
    assert.notEqual(res.status, 401);
    const auditZeile = new RegExp(
      `\\[audit\\] place_call ip=\\S+ to=${sternImMuster(maskNumber("+4915123123202"))} call=\\S+ provider=\\S+ requestedBy=owner-sub`,
    );
    await srv.warteBis(t, () => auditZeile.test(srv.stdout));
    assert.equal(srv.stdout.includes("4915123123202"), false);
    assert.ok(
      !/grund=stundenlimit/.test(srv.stdout),
      "Owner darf NIE per Stundenlimit gesperrt werden (R2)",
    );
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("(c) Profilloser Tenant -> stundenlimit (DEFAULT_PROFILE greift, kein Leck)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: oauthEnv(idp),
    seed: seedState({
      tenants: [subscriberTenant("t_np", "sub-np")],
    }),
  });
  try {
    const token = await idp.sign({ sub: "sub-np" });
    const placeCallArgs = { to: "+4915123123203", objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", placeCallArgs));
    assert.notEqual(res.status, 401);
    const auditZeile = new RegExp(
      `\\[audit\\] place_call_denied ip=\\S+ to=${sternImMuster(maskNumber("+4915123123203"))} grund=stundenlimit requestedBy=sub-np`,
    );
    await srv.warteBis(t, () => auditZeile.test(srv.stdout));
    assert.equal(srv.stdout.includes("4915123123203"), false);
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

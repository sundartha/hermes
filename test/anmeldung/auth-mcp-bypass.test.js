import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { legacyLocalBypassAllowed, makeMcpAuth } from "../../src/kundenkonto/auth.ts";
import { makeConfigOverrides } from "../helpers.js";
import { withFetch } from "../helpers.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";

const { withConfigOverrides } = makeConfigOverrides(config);
const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });

const LOCAL = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const reqWith = ({ remoteAddress = "203.0.113.7", auth } = {}) => ({
  socket: { remoteAddress },
  headers: auth ? { authorization: auth } : {},
});
const reqFrom = (remoteAddress) => reqWith({ remoteAddress });

function fakeRes() {
  const res = { statusCode: null, body: null };
  res.set = () => res;
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  return res;
}

test("AM1: legacyLocalBypassAllowed - Produktion verweigert jeden Socket", () => {
  for (const a of LOCAL) assert.equal(legacyLocalBypassAllowed(reqFrom(a), true), false, a);
  assert.equal(legacyLocalBypassAllowed(reqFrom("203.0.113.7"), true), false);
});

test("AM1: legacyLocalBypassAllowed - ausserhalb Produktion nur localhost", () => {
  for (const a of LOCAL) assert.equal(legacyLocalBypassAllowed(reqFrom(a), false), true, a);
  assert.equal(legacyLocalBypassAllowed(reqFrom("203.0.113.7"), false), false);
});

function withMcpConfig(overrides, fn) {
  return withConfigOverrides({ mcpAuth: "", mcpAuthToken: "", isProduction: false, ...overrides }, fn);
}

async function runMcpAuth(req, auth = mcpAuth) {
  let nexted = false;
  const res = fakeRes();
  await auth(req, res, () => {
    nexted = true;
  });
  return { nexted, statusCode: res.statusCode };
}

const DURCHGELASSEN = { nexted: true, statusCode: null };
const ABGEWIESEN = { nexted: false, statusCode: 401 };

for (const [fall, einstellung, auth, erwartet] of [
  ["MCP_AUTH=off, ohne Token: durchgelassen", { mcpAuth: "off" }, undefined, DURCHGELASSEN],
  ["MCP_AUTH=oauth, ohne Token: 401", { mcpAuth: "oauth" }, undefined, ABGEWIESEN],
  ["MCP_AUTH=token, richtiges Token: durchgelassen", { mcpAuth: "token", mcpAuthToken: "t0p" }, "Bearer t0p", DURCHGELASSEN],
  ["MCP_AUTH=token, falsches Token: 401", { mcpAuth: "token", mcpAuthToken: "t0p" }, "Bearer nope", ABGEWIESEN],
  ["MCP_AUTH=token, ohne Token: 401", { mcpAuth: "token", mcpAuthToken: "t0p" }, undefined, ABGEWIESEN],
  ["MCP_AUTH=token, aber kein Token eingestellt: 401", { mcpAuth: "token", mcpAuthToken: "" }, undefined, ABGEWIESEN],
  ["MCP_AUTH leer, richtiges Token: durchgelassen", { mcpAuth: "", mcpAuthToken: "leg" }, "Bearer leg", DURCHGELASSEN],
  ["MCP_AUTH leer, falsches Token: 401", { mcpAuth: "", mcpAuthToken: "leg" }, "Bearer x", ABGEWIESEN],
]) {
  test(`Aufruf von /mcp aus dem Internet bei ${fall}`, async () => {
    await withMcpConfig(einstellung, async () => {
      assert.deepEqual(await runMcpAuth(reqWith({ auth })), erwartet);
    });
  });
}

const OAUTH_METADATEN_FRIST_MS = 5_000;

test("WorkOS-Fristen: antwortet der Aussteller auf die OAuth-Metadaten nicht, bricht jeder der zwei Pfade nach 5 Sekunden ab", async () => {
  const frisch = await import("../../src/kundenkonto/auth.ts?workos-fristen");
  const frischAuth = frisch.makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
  await withFetch(antwortetNie, () =>
    withMcpConfig({ mcpAuth: "oauth", oauthIssuerUrl: "https://aussteller.test" }, async () => {
      const fristen = await mitKurzerFrist(async () => {
        const ergebnis = await runMcpAuth(reqWith({ auth: "Bearer ein.token.hier" }), frischAuth);
        assert.deepEqual(ergebnis, { nexted: false, statusCode: 401 });
      });

      assert.deepEqual(fristen, [OAUTH_METADATEN_FRIST_MS, OAUTH_METADATEN_FRIST_MS]);
    }),
  );
});

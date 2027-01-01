import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createRateLimiter } from "../../src/utils/middleware.ts";
import { config } from "../../src/config.ts";
import { makeMcpAuth } from "../../src/kundenkonto/auth.ts";
import { mcpPost } from "../helpers.js";

const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });

const HTTP_UNAUTHORIZED = 401;
const STATIC_CHALLENGE = 'Bearer error="invalid_token"';

async function withServerConfig({ mcpAuth, mcpAuthToken, isProduction }, fn) {
  const saved = {
    mcpAuth: config.auth.mcpAuth,
    mcpAuthToken: config.auth.mcpAuthToken,
    isProduction: config.server.isProduction,
  };
  config.auth.mcpAuth = mcpAuth;
  config.auth.mcpAuthToken = mcpAuthToken;
  config.server.isProduction = isProduction;
  try {
    return await fn();
  } finally {
    config.auth.mcpAuth = saved.mcpAuth;
    config.auth.mcpAuthToken = saved.mcpAuthToken;
    config.server.isProduction = saved.isProduction;
  }
}

const TOOLS_LIST_BODY = { jsonrpc: "2.0", id: 1, method: "tools/list" };

async function mountMcpAuthProbe() {
  const app = express();
  app.use(createRateLimiter(1000));
  let handlerReached = false;
  app.post("/mcp", mcpAuth, (_req, res) => {
    handlerReached = true;
    res.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    reachedHandler: () => handlerReached,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

for (const { fall, modus, gesetzt, isProduction = true, bearer } of [
  { fall: "P6-T1: MCP_AUTH=token ohne MCP_AUTH_TOKEN, auch außerhalb der Produktion", modus: "token", gesetzt: "", isProduction: false, bearer: null },
  { fall: "P6-T2a: falsches Token", modus: "token", gesetzt: "p6-token", bearer: "falsch" },
  { fall: "P6-T2b: kein Token", modus: "token", gesetzt: "p6-token", bearer: null },
  { fall: "P6-T3: falsches Token bei leerem MCP_AUTH", modus: "", gesetzt: "p6-legacy", bearer: "falsch" },
]) {
  test(`${fall}: /mcp antwortet 401, und kein Werkzeug läuft`, async () => {
    await withServerConfig({ mcpAuth: modus, mcpAuthToken: gesetzt, isProduction }, async () => {
      const srv = await mountMcpAuthProbe();
      try {
        const res = await mcpPost(`${srv.base}/mcp`, bearer, TOOLS_LIST_BODY);
        assert.equal(res.status, HTTP_UNAUTHORIZED);
        assert.equal(res.headers.get("www-authenticate"), STATIC_CHALLENGE);
        assert.deepEqual(await res.json(), { error: "unauthorized" });
        assert.equal(srv.reachedHandler(), false);
      } finally {
        await srv.close();
      }
    });
  });
}

test("P6-T2c: mit dem gesetzten Token antwortet /mcp", async () => {
  await withServerConfig({ mcpAuth: "token", mcpAuthToken: "p6-token", isProduction: true }, async () => {
    const srv = await mountMcpAuthProbe();
    try {
      await mcpPost(`${srv.base}/mcp`, "p6-token", TOOLS_LIST_BODY);
      assert.equal(srv.reachedHandler(), true);
    } finally {
      await srv.close();
    }
  });
});

test("P6-T4: Legacy ohne MCP_AUTH_TOKEN in Produktion -> 401 statische Challenge, Handler nie erreicht", async () => {
  await withServerConfig({ mcpAuth: "", mcpAuthToken: "", isProduction: true }, async () => {
    const srv = await mountMcpAuthProbe();
    try {
      const res = await mcpPost(`${srv.base}/mcp`, null, TOOLS_LIST_BODY);
      assert.equal(res.status, HTTP_UNAUTHORIZED);
      assert.equal(res.headers.get("www-authenticate"), STATIC_CHALLENGE);
      const body = await res.json();
      assert.deepEqual(body, {
        error: "MCP_AUTH_TOKEN nicht gesetzt - /mcp ist nur von localhost (ausserhalb Produktion) erreichbar",
      });
      assert.equal(srv.reachedHandler(), false, "der Handler darf in Produktion nie erreicht werden");
    } finally {
      await srv.close();
    }
  });
});

test("P6-T4b (Gegenprobe): dieselbe Anfrage ausserhalb Produktion - Bypass unveraendert, Handler erreicht", async () => {
  await withServerConfig({ mcpAuth: "", mcpAuthToken: "", isProduction: false }, async () => {
    const srv = await mountMcpAuthProbe();
    try {
      const res = await mcpPost(`${srv.base}/mcp`, null, TOOLS_LIST_BODY);
      assert.notEqual(res.status, HTTP_UNAUTHORIZED);
      assert.equal(srv.reachedHandler(), true, "ausserhalb Produktion bleibt der Loopback-Bypass unveraendert");
    } finally {
      await srv.close();
    }
  });
});

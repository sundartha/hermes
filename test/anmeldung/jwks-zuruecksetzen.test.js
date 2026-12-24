import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { config } from "../../src/config.ts";
import { _resetJwksCache, makeMcpAuth, OAUTH_SCOPES } from "../../src/kundenkonto/auth.js";
import { warteBis } from "../pg-helpers.js";

const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
const ZEITGRENZE_MS = 120_000;
const AUDIENCE = "https://agent.test/mcp";
const START_MS = Date.parse("2031-01-01T00:00:00.000Z");
const MINUTE_MS = 60_000;
const TAG_S = 24 * 60 * 60;
const RUNDEN = 500;

const runde = () => new Promise((r) => setImmediate(r));

async function frage(token) {
  let weiter = false;
  const res = { set: () => res, status: () => res, json: () => res };
  const req = { socket: { remoteAddress: "203.0.113.7" }, headers: { authorization: `Bearer ${token}` } };
  await mcpAuth(req, res, () => {
    weiter = true;
  });
  return weiter;
}

test("jwks Reset: nach dem Zuruecksetzen laeuft nur ein Erneuerungstakt, nicht der alte dazu", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START_MS });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "kid-reset", alg: "RS256", use: "sig" };
  let abrufe = 0;
  const abrufGemeldet = new EventEmitter();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/.well-known/openid-configuration") {
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    }
    abrufe += 1;
    res.end(JSON.stringify({ keys: [jwk] }));
    abrufGemeldet.emit("aenderung");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  const gesichert = { ...config.auth };
  Object.assign(config.auth, { mcpAuth: "oauth", oauthIssuerUrl: issuer, oauthAudience: AUDIENCE });
  try {
    const jwt = new SignJWT({ scope: OAUTH_SCOPES.join(" ") });
    jwt.setProtectedHeader({ alg: "RS256", kid: jwk.kid });
    jwt.setIssuer(issuer);
    jwt.setAudience(AUDIENCE);
    jwt.setSubject("sub-reset");
    jwt.setIssuedAt(Math.floor(START_MS / 1000));
    jwt.setExpirationTime(Math.floor(START_MS / 1000) + TAG_S);
    const token = await jwt.sign(privateKey);
    _resetJwksCache();
    assert.equal(await frage(token), true);
    _resetJwksCache();
    assert.equal(await frage(token), true);
    assert.equal(abrufe, 2);
    t.mock.timers.tick(5 * MINUTE_MS);
    await warteBis(t, { quellen: [abrufGemeldet] }, () => abrufe >= 3);
    for (let i = 0; i < RUNDEN; i += 1) await runde();
    assert.equal(abrufe, 3);
  } finally {
    Object.assign(config.auth, gesichert);
    _resetJwksCache();
    await new Promise((r) => server.close(r));
  }
});

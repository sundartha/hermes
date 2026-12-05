import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { config } from "../../src/config.ts";
import { _resetJwksCache, makeMcpAuth, OAUTH_SCOPES } from "../../src/auth.js";

const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
const AUDIENCE = "https://agent.test/mcp";
const START_MS = Date.parse("2031-01-01T00:00:00.000Z");
const MINUTE_MS = 60_000;
const TAG_S = 24 * 60 * 60;
const RUNDEN = 500;

const runde = () => new Promise((r) => setImmediate(r));

async function startAnbieter(jwk) {
  const zustand = { abrufe: 0, erkennungen: 0, erkennungOffen: true };
  const server = http.createServer((req, res) => {
    const kopf = { "content-type": "application/json" };
    if (req.url === "/.well-known/openid-configuration") {
      zustand.erkennungen += 1;
      if (!zustand.erkennungOffen) {
        res.writeHead(500, kopf);
        return res.end("{}");
      }
      res.writeHead(200, kopf);
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    }
    if (req.url !== "/jwks") {
      res.writeHead(404, kopf);
      return res.end("{}");
    }
    zustand.abrufe += 1;
    res.writeHead(200, kopf);
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  return {
    issuer,
    zustand,
    erkennung: (offen) => {
      zustand.erkennungOffen = offen;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

async function frage(token) {
  const antwort = { status: null };
  const res = {
    set: () => res,
    status: (code) => {
      antwort.status = code;
      return res;
    },
    json: () => res,
  };
  let weiter = false;
  const req = { socket: { remoteAddress: "203.0.113.7" }, headers: { authorization: `Bearer ${token}` } };
  await mcpAuth(req, res, () => {
    weiter = true;
  });
  return weiter ? 200 : antwort.status;
}

async function mitAnbieter(t, lauf) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START_MS });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "kid-eins", alg: "RS256", use: "sig" };
  const anbieter = await startAnbieter(jwk);
  _resetJwksCache();
  const gesichert = { ...config.auth };
  Object.assign(config.auth, { mcpAuth: "oauth", oauthIssuerUrl: anbieter.issuer, oauthAudience: AUDIENCE });
  const jwt = new SignJWT({ scope: OAUTH_SCOPES.join(" ") });
  jwt.setProtectedHeader({ alg: "RS256", kid: "kid-eins" });
  jwt.setIssuer(anbieter.issuer);
  jwt.setAudience(AUDIENCE);
  jwt.setSubject("sub-gleichzeitig");
  jwt.setIssuedAt(Math.floor(START_MS / 1000));
  jwt.setExpirationTime(Math.floor(START_MS / 1000) + TAG_S);
  const token = await jwt.sign(privateKey);
  try {
    await lauf({ anbieter, token, vor: (ms) => t.mock.timers.tick(ms) });
  } finally {
    Object.assign(config.auth, gesichert);
    _resetJwksCache();
    await anbieter.close();
  }
}

async function warte(anzahl) {
  for (let i = 0; i < anzahl; i += 1) await runde();
}

test("jwks gleichzeitig: zwei erste Anfragen teilen eine Erkennung und holen nach 5 Minuten genau einmal", async (t) => {
  await mitAnbieter(t, async ({ anbieter, token, vor }) => {
    const antworten = await Promise.all([frage(token), frage(token)]);
    assert.deepEqual(antworten, [200, 200]);
    assert.equal(anbieter.zustand.erkennungen, 1);
    const davor = anbieter.zustand.abrufe;
    vor(5 * MINUTE_MS);
    await warte(RUNDEN);
    assert.equal(anbieter.zustand.abrufe - davor, 1);
  });
});

test("jwks gleichzeitig: nach dem Zuruecksetzen holt kein Takt der gleichzeitigen Anfragen mehr", async (t) => {
  await mitAnbieter(t, async ({ anbieter, token, vor }) => {
    await Promise.all([frage(token), frage(token), frage(token)]);
    _resetJwksCache();
    const davor = anbieter.zustand.abrufe;
    vor(10 * MINUTE_MS);
    await warte(RUNDEN);
    assert.equal(anbieter.zustand.abrufe, davor);
  });
});

test("jwks gleichzeitig: scheitert die Erkennung, scheitern alle gleichzeitigen Aufrufer und die naechste Anfrage versucht es neu", async (t) => {
  await mitAnbieter(t, async ({ anbieter, token }) => {
    anbieter.erkennung(false);
    assert.deepEqual(await Promise.all([frage(token), frage(token)]), [401, 401]);
    assert.equal(anbieter.zustand.erkennungen >= 1, true);
    const nachFehler = anbieter.zustand.erkennungen;
    anbieter.erkennung(true);
    assert.equal(await frage(token), 200);
    assert.ok(anbieter.zustand.erkennungen > nachFehler);
  });
});

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { config } from "../../src/config.ts";
import { echtWarten } from "../echt-warten.js";
import { _resetJwksCache, makeMcpAuth, OAUTH_SCOPES } from "../../src/auth.js";

const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
const AUDIENCE = "https://agent.test/mcp";
const START_MS = Date.parse("2031-01-01T00:00:00.000Z");
const MINUTE_MS = 60_000;
const SEKUNDE_MS = 1_000;
const ABRUF_FRIST_MS = 3_000;
const NACHLAUF_MS = 200;
const FEHLER_LOG = "jwks_erneuerung_fehlgeschlagen";

async function neuerSchluessel(kid) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

async function startAnbieter() {
  const zustand = { abrufe: 0, schluessel: [], antwort: 200, warte: null };
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/openid-configuration") {
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    }
    if (req.url !== "/jwks") {
      res.statusCode = 404;
      return res.end("{}");
    }
    zustand.abrufe += 1;
    const warte = zustand.warte;
    zustand.warte = null;
    res.statusCode = zustand.antwort;
    res.end(JSON.stringify({ keys: zustand.schluessel.map((s) => s.jwk) }));
    warte?.();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  zustand.naechsterAbruf = () => new Promise((r) => (zustand.warte = r));
  zustand.issuer = issuer;
  zustand.close = () => new Promise((r) => server.close(r));
  return zustand;
}

const signiere = (anbieter, schluessel) =>
  new SignJWT({ scope: OAUTH_SCOPES.join(" ") })
    .setProtectedHeader({ alg: "RS256", kid: schluessel.kid })
    .setIssuer(anbieter.issuer)
    .setAudience(AUDIENCE)
    .setSubject("sub-jwks")
    .setIssuedAt(Math.floor(Date.now() / SEKUNDE_MS))
    .setExpirationTime(Math.floor(Date.now() / SEKUNDE_MS) + 24 * 60 * 60)
    .sign(schluessel.privateKey);

async function frage(token) {
  const res = { statusCode: null };
  res.set = () => res;
  res.status = (c) => ((res.statusCode = c), res);
  res.json = () => res;
  let weiter = false;
  const req = { socket: { remoteAddress: "203.0.113.7" }, headers: { authorization: `Bearer ${token}` } };
  await mcpAuth(req, res, () => (weiter = true));
  return weiter ? 200 : res.statusCode;
}

async function mitAnbieter(t, lauf) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START_MS });
  const anbieter = await startAnbieter();
  const schluessel = await neuerSchluessel("kid-eins");
  anbieter.schluessel = [schluessel];
  _resetJwksCache();
  const gesichert = { mcpAuth: config.auth.mcpAuth, oauthIssuerUrl: config.auth.oauthIssuerUrl, oauthAudience: config.auth.oauthAudience };
  Object.assign(config.auth, { mcpAuth: "oauth", oauthIssuerUrl: anbieter.issuer, oauthAudience: AUDIENCE });
  try {
    await lauf({ anbieter, schluessel });
  } finally {
    Object.assign(config.auth, gesichert);
    _resetJwksCache();
    await anbieter.close();
  }
}

async function erneuereImHintergrund(t, anbieter, ms) {
  const abruf = anbieter.naechsterAbruf();
  t.mock.timers.tick(ms);
  const kam = await Promise.race([abruf.then(() => true), echtWarten(ABRUF_FRIST_MS).then(() => false)]);
  assert.equal(kam, true, "Hintergrundabruf der Schluessel blieb aus");
  await echtWarten(NACHLAUF_MS);
}

test("jwks K1+K2: Schluessel werden im Hintergrund genau einmal je 5 Minuten geholt, die Anfrage nach 10 Minuten holt nichts", async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel }) => {
    assert.equal(await frage(await signiere(anbieter, schluessel)), 200);
    assert.equal(anbieter.abrufe, 1);
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    assert.equal(anbieter.abrufe, 2);
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS + SEKUNDE_MS);
    assert.equal(anbieter.abrufe, 3);
    const vorher = anbieter.abrufe;
    assert.equal(await frage(await signiere(anbieter, schluessel)), 200);
    assert.equal(anbieter.abrufe, vorher);
  });
});

test("jwks K3: unbekannte kid holt einmal nach, weitere unbekannte kid in der 30-s-Sperre nicht", async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel }) => {
    assert.equal(await frage(await signiere(anbieter, schluessel)), 200);
    const zweiter = await neuerSchluessel("kid-zwei");
    const dritter = await neuerSchluessel("kid-drei");
    anbieter.schluessel = [schluessel, zweiter];
    t.mock.timers.tick(31 * SEKUNDE_MS);
    const vorher = anbieter.abrufe;
    assert.equal(await frage(await signiere(anbieter, zweiter)), 200);
    assert.equal(anbieter.abrufe, vorher + 1);
    assert.equal(await frage(await signiere(anbieter, dritter)), 401);
    assert.equal(anbieter.abrufe, vorher + 1);
  });
});

test("jwks K4: scheitert die Hintergrunderneuerung, bleibt 200 mit der bekannten kid, der Fehler steht einmal im Log ohne Schluessel", async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel }) => {
    const token = await signiere(anbieter, schluessel);
    assert.equal(await frage(token), 200);
    const zeilen = [];
    t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
    anbieter.antwort = 500;
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    assert.equal(await frage(token), 200);
    const fehler = zeilen.filter((z) => z.includes(FEHLER_LOG));
    assert.equal(fehler.length, 1);
    assert.equal(fehler[0].includes(token), false);
    assert.equal(fehler[0].includes(schluessel.jwk.n), false);
  });
});

test("jwks K5: falsche Signatur ergibt weiter 401", async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel }) => {
    assert.equal(await frage(await signiere(anbieter, schluessel)), 200);
    const fremd = await neuerSchluessel(schluessel.kid);
    assert.equal(await frage(await signiere(anbieter, fremd)), 401);
  });
});

test("jwks K4: nach gelungener Erneuerung wird ein neuer Fehler wieder gemeldet", async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel }) => {
    assert.equal(await frage(await signiere(anbieter, schluessel)), 200);
    const zeilen = [];
    t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
    anbieter.antwort = 500;
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    anbieter.antwort = 200;
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    anbieter.antwort = 500;
    await erneuereImHintergrund(t, anbieter, 5 * MINUTE_MS);
    assert.equal(zeilen.filter((z) => z.includes(FEHLER_LOG)).length, 2);
  });
});

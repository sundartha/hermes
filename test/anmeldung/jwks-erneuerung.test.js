import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { config } from "../../src/config.ts";
import { _resetJwksCache, makeMcpAuth, OAUTH_SCOPES } from "../../src/auth.js";
import { warteBis } from "../pg-helpers.js";

const ERLAUBT = () => ({ allowed: true, retryAfterS: 0 });
const mcpAuth = makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
const ZEITGRENZE_MS = 120_000;
const AUDIENCE = "https://agent.test/mcp";
const START_MS = Date.parse("2031-01-01T00:00:00.000Z");
const MINUTE_MS = 60_000;
const SEKUNDE_MS = 1_000;
const TAG_S = 24 * 60 * 60;
const NACHLAUF_RUNDEN = 300;
const FEHLER_LOG = "jwks_erneuerung_fehlgeschlagen";
const FEHLER_ZEILE = "[audit] jwks_erneuerung_fehlgeschlagen ip=system grund=ERR_JOSE_GENERIC";

const runde = () => new Promise((r) => setImmediate(r));

async function runden(anzahl, bis = () => false) {
  for (let i = 0; i < anzahl && !bis(); i += 1) await runde();
}

async function neuerSchluessel(kid) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

async function startAnbieter() {
  const zustand = { abrufe: 0, schluessel: [], antwort: 200 };
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    const kopf = { "content-type": "application/json" };
    if (req.url === "/.well-known/openid-configuration") {
      res.writeHead(200, kopf);
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    }
    if (req.url !== "/jwks") {
      res.writeHead(404, kopf);
      return res.end("{}");
    }
    zustand.abrufe += 1;
    res.writeHead(zustand.antwort, kopf);
    res.end(JSON.stringify({ keys: zustand.schluessel.map((s) => s.jwk) }));
    ereignisse.emit("aenderung");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  return {
    issuer,
    ereignisse,
    zaehler: () => zustand.abrufe,
    setzeSchluessel: (liste) => {
      zustand.schluessel = liste;
    },
    setzeAntwort: (status) => {
      zustand.antwort = status;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

function mitUhr(t) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START_MS });
  const stand = { ms: START_MS };
  return {
    sekunden: () => Math.floor(stand.ms / SEKUNDE_MS),
    vor: (ms) => {
      stand.ms += ms;
      t.mock.timers.tick(ms);
    },
  };
}

function signiere(anbieter, uhr, schluessel) {
  const jwt = new SignJWT({ scope: OAUTH_SCOPES.join(" ") });
  jwt.setProtectedHeader({ alg: "RS256", kid: schluessel.kid });
  jwt.setIssuer(anbieter.issuer);
  jwt.setAudience(AUDIENCE);
  jwt.setSubject("sub-jwks");
  jwt.setIssuedAt(uhr.sekunden());
  jwt.setExpirationTime(uhr.sekunden() + TAG_S);
  return jwt.sign(schluessel.privateKey);
}

async function frage(token, auth = mcpAuth) {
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
  await auth(req, res, () => {
    weiter = true;
  });
  return weiter ? 200 : antwort.status;
}

async function mitAnbieter(t, lauf) {
  const uhr = mitUhr(t);
  const anbieter = await startAnbieter();
  const schluessel = await neuerSchluessel("kid-eins");
  anbieter.setzeSchluessel([schluessel]);
  _resetJwksCache();
  const gesichert = {
    mcpAuth: config.auth.mcpAuth,
    oauthIssuerUrl: config.auth.oauthIssuerUrl,
    oauthAudience: config.auth.oauthAudience,
  };
  Object.assign(config.auth, { mcpAuth: "oauth", oauthIssuerUrl: anbieter.issuer, oauthAudience: AUDIENCE });
  try {
    await lauf({ anbieter, schluessel, uhr });
  } finally {
    Object.assign(config.auth, gesichert);
    _resetJwksCache();
    await anbieter.close();
  }
}

async function erneuereImHintergrund(t, { anbieter, uhr }, ms) {
  const vorher = anbieter.zaehler();
  uhr.vor(ms);
  const kam = await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.zaehler() > vorher);
  assert.equal(kam, true, "Hintergrundabruf der Schluessel blieb aus");
  await runden(NACHLAUF_RUNDEN);
}

test("jwks K1+K2: Schluessel werden im Hintergrund genau einmal je 5 Minuten geholt, die Anfrage nach 10 Minuten holt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    assert.equal(await frage(await signiere(anbieter, uhr, schluessel)), 200);
    assert.equal(anbieter.zaehler(), 1);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    assert.equal(anbieter.zaehler(), 2);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS + SEKUNDE_MS);
    assert.equal(anbieter.zaehler(), 3);
    assert.equal(await frage(await signiere(anbieter, uhr, schluessel)), 200);
    assert.equal(anbieter.zaehler(), 3);
  });
});

test("jwks K3: unbekannte kid holt einmal nach, weitere unbekannte kid in der 30-s-Sperre nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    assert.equal(await frage(await signiere(anbieter, uhr, schluessel)), 200);
    const zweiter = await neuerSchluessel("kid-zwei");
    const dritter = await neuerSchluessel("kid-drei");
    anbieter.setzeSchluessel([schluessel, zweiter]);
    uhr.vor(31 * SEKUNDE_MS);
    assert.equal(await frage(await signiere(anbieter, uhr, zweiter)), 200);
    assert.equal(anbieter.zaehler(), 2);
    assert.equal(await frage(await signiere(anbieter, uhr, dritter)), 401);
    assert.equal(anbieter.zaehler(), 2);
  });
});

test("jwks K4: scheitert die Hintergrunderneuerung, bleibt 200 mit der bekannten kid, der Fehler steht einmal im Log ohne Schluessel", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    const token = await signiere(anbieter, uhr, schluessel);
    assert.equal(await frage(token), 200);
    const zeilen = [];
    t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
    anbieter.setzeAntwort(500);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    assert.equal(await frage(token), 200);
    const fehler = zeilen.filter((z) => z.includes(FEHLER_LOG));
    assert.equal(fehler.length, 1);
    assert.equal(fehler[0], FEHLER_ZEILE);
    assert.equal(fehler[0].includes(token), false);
    assert.equal(fehler[0].includes(schluessel.jwk.n), false);
  });
});

test("jwks K4: nach gelungener Erneuerung wird ein neuer Fehler wieder gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    assert.equal(await frage(await signiere(anbieter, uhr, schluessel)), 200);
    const zeilen = [];
    t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
    anbieter.setzeAntwort(500);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    anbieter.setzeAntwort(200);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    anbieter.setzeAntwort(500);
    await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
    assert.equal(zeilen.filter((z) => z.includes(FEHLER_LOG)).length, 2);
  });
});

test("jwks K4: der erste Fehler eines frisch geladenen Moduls wird gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    const frisch = await import("../../src/auth.js?frisch");
    const frischAuth = frisch.makeMcpAuth({ ablehnungsDrossel: ERLAUBT, ipSperre: ERLAUBT });
    try {
      assert.equal(await frage(await signiere(anbieter, uhr, schluessel), frischAuth), 200);
      const zeilen = [];
      t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
      anbieter.setzeAntwort(500);
      await erneuereImHintergrund(t, { anbieter, uhr }, 5 * MINUTE_MS);
      assert.equal(zeilen.filter((z) => z.includes(FEHLER_LOG)).length, 1);
    } finally {
      frisch._resetJwksCache();
    }
  });
});

test("jwks K5: falsche Signatur ergibt weiter 401", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAnbieter(t, async ({ anbieter, schluessel, uhr }) => {
    assert.equal(await frage(await signiere(anbieter, uhr, schluessel)), 200);
    const fremd = await neuerSchluessel(schluessel.kid);
    assert.equal(await frage(await signiere(anbieter, uhr, fremd)), 401);
  });
});

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { uhrStellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OIDC_KAUF_ECHT_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "./erfundene-geheimnisse.js";

const ZEITPUNKT = "2026-03-02T10:00:00.000Z";

async function status(url, headers) {
  const antwort = await abrufMitFrist(url, { redirect: "manual", headers });
  await antwort.text();
  return antwort.status;
}

async function statusNacheinander(url, aufrufe) {
  const ergebnis = [];
  for (const headers of aufrufe) ergebnis.push(await status(url, headers));
  return ergebnis;
}

describe("Grenzen je Adresse hinter Cloudflare: 3 Aufrufe und 2 Anmeldungen pro Minute", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: {
        RATE_LIMIT_PER_MIN: "3",
        LOGIN_RATE_LIMIT_PER_MIN: "2",
        SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
        OIDC_CLIENT_ID: "besucher-hinter-cloudflare",
        OIDC_CLIENT_SECRET: OIDC_KAUF_ECHT_GEHEIMNIS,
      },
    });
    await uhrStellen(srv, ZEITPUNKT);
  });
  after(() => srv?.stop());

  test("hat ein Besucher seine Grenze verbraucht, bekommt ein anderer über dieselbe Cloudflare-Adresse weiter Antworten", async () => {
    const ergebnis = await statusNacheinander(`${srv.localUrl}/healthz`, [
      { "CF-Connecting-IP": "203.0.113.1", "X-Forwarded-For": "172.68.0.1" },
      { "CF-Connecting-IP": "203.0.113.1", "X-Forwarded-For": "172.68.0.1" },
      { "CF-Connecting-IP": "203.0.113.1", "X-Forwarded-For": "172.68.0.1" },
      { "CF-Connecting-IP": "203.0.113.1", "X-Forwarded-For": "172.68.0.1" },
      { "CF-Connecting-IP": "203.0.113.2", "X-Forwarded-For": "172.68.0.1" },
    ]);
    assert.deepEqual(ergebnis, [200, 200, 200, 429, 200]);
  });

  test("ein Besucher, der über vier Cloudflare-Adressen kommt, zählt als einer", async () => {
    const ergebnis = await statusNacheinander(`${srv.localUrl}/healthz`, [
      { "CF-Connecting-IP": "203.0.113.3", "X-Forwarded-For": "172.68.1.1" },
      { "CF-Connecting-IP": "203.0.113.3", "X-Forwarded-For": "172.68.1.2" },
      { "CF-Connecting-IP": "203.0.113.3", "X-Forwarded-For": "172.68.1.3" },
      { "CF-Connecting-IP": "203.0.113.3", "X-Forwarded-For": "172.68.1.4" },
    ]);
    assert.deepEqual(ergebnis, [200, 200, 200, 429]);
  });

  test("ein Bot umgeht seine Grenze nicht mit erfundenen Einträgen in X-Forwarded-For", async () => {
    const ergebnis = await statusNacheinander(`${srv.localUrl}/healthz`, [
      { "CF-Connecting-IP": "203.0.113.4", "X-Forwarded-For": "198.51.100.1, 172.68.2.1" },
      { "CF-Connecting-IP": "203.0.113.4", "X-Forwarded-For": "198.51.100.2, 172.68.2.2" },
      { "CF-Connecting-IP": "203.0.113.4", "X-Forwarded-For": "198.51.100.3, 172.68.2.3" },
      { "CF-Connecting-IP": "203.0.113.4", "X-Forwarded-For": "198.51.100.4, 172.68.2.4" },
    ]);
    assert.deepEqual(ergebnis, [200, 200, 200, 429]);
  });

  test("ohne gültige CF-Connecting-IP zählt der letzte Eintrag in X-Forwarded-For", async () => {
    const ergebnis = await statusNacheinander(`${srv.localUrl}/healthz`, [
      { "CF-Connecting-IP": "quatsch", "X-Forwarded-For": "198.51.100.5, 172.68.3.1" },
      { "CF-Connecting-IP": "quark", "X-Forwarded-For": "198.51.100.6, 172.68.3.1" },
      { "X-Forwarded-For": "198.51.100.7, 172.68.3.1" },
      { "X-Forwarded-For": "198.51.100.8, 172.68.3.1" },
      { "X-Forwarded-For": "198.51.100.8, 172.68.3.2" },
    ]);
    assert.deepEqual(ergebnis, [200, 200, 200, 429, 200]);
  });

  test("hat ein Besucher seine Anmeldeversuche verbraucht, kann sich ein anderer über dieselbe Cloudflare-Adresse weiter anmelden", async () => {
    const ergebnis = await statusNacheinander(`${srv.localUrl}/auth/login`, [
      { "CF-Connecting-IP": "203.0.113.5", "X-Forwarded-For": "172.68.4.1" },
      { "CF-Connecting-IP": "203.0.113.5", "X-Forwarded-For": "172.68.4.1" },
      { "CF-Connecting-IP": "203.0.113.5", "X-Forwarded-For": "172.68.4.1" },
      { "CF-Connecting-IP": "203.0.113.6", "X-Forwarded-For": "172.68.4.1" },
    ]);
    assert.deepEqual(ergebnis, [302, 302, 429, 302]);
  });
});

describe("Interne Schnittstelle /api/state: nur für Aufrufe vom eigenen Rechner", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufTestdatenbank();
  });
  after(() => srv?.stop());

  test("ein Aufruf vom eigenen Rechner ohne Kopfzeilen eines Proxys bekommt Antwort", async () => {
    assert.equal(await status(`${srv.localUrl}/api/state`, {}), 200);
  });

  for (const adresse of ["203.0.113.1", "127.0.0.1", "quatsch", ""]) {
    test(`ein Aufruf mit CF-Connecting-IP "${adresse}" gilt nie als lokal und wird abgewiesen`, async () => {
      assert.equal(await status(`${srv.localUrl}/api/state`, { "CF-Connecting-IP": adresse }), 403);
    });
  }
});

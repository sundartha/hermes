import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const EXPECTED = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

const direktive = (csp, name) =>
  csp
    .split(";")
    .map((teil) => teil.trim())
    .find((teil) => teil === name || teil.startsWith(`${name} `)) ?? null;
const quellen = (csp, name) => (direktive(csp, name) ?? "").split(/\s+/).slice(1).sort();
const STRIPE_SKRIPTE = ["https://js.stripe.com", "https://*.js.stripe.com"];
const ELEVENLABS_GESPRAECH = [
  "https://api.elevenlabs.io",
  "https://livekit.rtc.elevenlabs.io",
  "wss://livekit.rtc.elevenlabs.io",
];
const HSTS_MIN_MAX_AGE_SECONDS = 15552000;

test("Security-Header", async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    await t.test("auf einer Nicht-API-Route gesetzt, CSP laesst ausser dem eigenen Server nur Stripe und Verbindungen fuer das Gespraech mit ElevenLabs zu + HSTS", async () => {
      const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
      assert.equal(res.status, 200);
      for (const [name, value] of Object.entries(EXPECTED))
        assert.equal(res.headers.get(name), value);
      const csp = res.headers.get("content-security-policy");
      assert.match(csp, /default-src 'self'/);
      assert.deepEqual(quellen(csp, "script-src"), ["'self'", ...STRIPE_SKRIPTE].sort());
      assert.deepEqual(quellen(csp, "frame-src"), [...STRIPE_SKRIPTE, "https://hooks.stripe.com"].sort());
      assert.deepEqual(
        quellen(csp, "connect-src"),
        ["'self'", "https://api.stripe.com", ...ELEVENLABS_GESPRAECH].sort(),
      );
      assert.equal(
        direktive(csp, "style-src"),
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      );
      assert.equal(
        direktive(csp, "font-src"),
        "font-src 'self' https://fonts.gstatic.com",
      );

      const hsts = res.headers.get("strict-transport-security");
      assert.ok(hsts, "Strict-Transport-Security fehlt");
      assert.ok(Number(/max-age=(\d+)/.exec(hsts)?.[1]) >= HSTS_MIN_MAX_AGE_SECONDS);
      assert.match(hsts, /includeSubDomains/i);
    });

    await t.test("auf /api/state gesetzt, zusaetzlich Cache-Control: no-store", async () => {
      const res = await abrufMitFrist(`${srv.localUrl}/api/state`);
      assert.equal(res.status, 200);
      for (const [name, value] of Object.entries(EXPECTED))
        assert.equal(res.headers.get(name), value);
      assert.equal(res.headers.get("cache-control"), "no-store");
    });

    await t.test("eine Nicht-API-Route wird ohne no-store ausgeliefert", async () => {
      const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
      assert.notEqual(res.headers.get("cache-control"), "no-store");
    });
  } finally {
    await srv.stop();
  }
});

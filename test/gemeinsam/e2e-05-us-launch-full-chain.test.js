import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { prodEnv } from "../prod-env.js";
import { resolveOnboardCountry, tenantGeoForCountry } from "../../src/kundenkonto/geo/resolve.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

test("Schritt 1a: Hermes startet unter Produktionswerten mit einem Kunden in den USA, der seine US-Nummer verbunden hat (ex E2E-05)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: prodEnv(),
    seed: seedState({
      tenants: [{ id: "t_e2e05a", status: "active", country: "US", privateNumber: "+14155550123" }],
    }),
  });
  try {
    const health = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(health.status, 200, "Server bootet unter Produktionswerten mit einem US-Tenant");
  } finally {
    await srv.stop();
  }
});

test("Schritt 1b: Onboard country=US liefert Land und Zeitzone ohne Sprache (ex E2E-05)", async () => {
  const country = resolveOnboardCountry({
    userCountry: "US",
    proposedCountry: null,
    fallbackCountry: "DE",
  });
  assert.equal(country, "US");
  const geo = tenantGeoForCountry(country);
  assert.deepEqual(geo, { country: "US", timezone: "America/New_York" });

  const srv = await starteHermesAufTestdatenbank({
    env: prodEnv(),
    seed: seedState({
      tenants: [{ id: "t_e2e05b", status: "active", ...geo }],
    }),
  });
  try {
    const health = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(health.status, 200, "Server bootet unter Produktionswerten mit einem US-Tenant");
  } finally {
    await srv.stop();
  }
});

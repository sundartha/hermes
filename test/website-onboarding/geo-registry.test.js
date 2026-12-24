import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { geoLookupAdapter } from "../../src/kundenkonto/geo/registry.ts";

function withGeoEnabled(value, fn) {
  const original = config.provisioning.geoEnabled;
  config.provisioning.geoEnabled = value;
  try {
    return fn();
  } finally {
    config.provisioning.geoEnabled = original;
  }
}

const ANFRAGE_ADRESSEN = ["1.2.3.4", "0.0.0.0", "", undefined];

for (const { schalter, geoEnabled } of [
  { schalter: "aus", geoEnabled: false },
  { schalter: "an", geoEnabled: true },
]) {
  test(`S1-15: GEO_ENABLED ${schalter} -> die Geo-Ermittlung nennt fuer keine IP ein Land und wirft nicht`, () => {
    withGeoEnabled(geoEnabled, () => {
      const landZurIp = geoLookupAdapter();
      for (const ip of ANFRAGE_ADRESSEN) assert.equal(landZurIp(ip), null, `IP ${ip}`);
    });
  });
}

test("VOICE-05 (Mechanismus, gruen) - ohne GEO_ENABLED in der Env bleibt geoEnabled false (Default AUS)", async () => {
  const saved = process.env.GEO_ENABLED;
  try {
    delete process.env.GEO_ENABLED;
    const fresh = await import("../../src/config.ts?voice05");
    assert.equal(fresh.config.provisioning.geoEnabled, false);
  } finally {
    if (saved === undefined) delete process.env.GEO_ENABLED;
    else process.env.GEO_ENABLED = saved;
  }
});

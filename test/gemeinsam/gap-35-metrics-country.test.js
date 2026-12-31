import { test } from "node:test";
import assert from "node:assert/strict";
import { createMetrics } from "../../src/elevenlabs/registry.ts";

test("das Ablehnungs-Ereignis ist PII-frei: nur grund/country/language (GAP-35)", () => {
  const logged = [];
  const metrics = createMetrics({ enabled: true, log: (kind, payload) => logged.push({ kind, payload }) });
  metrics.logCallDenied({
    grund: "land",
    country: "DE",
    language: "de",
    to: "+4915112345678",
    tenantId: "t_leak",
    transcript: "vertrauliches Gespraech",
  });
  assert.equal(logged.length, 1);
  assert.equal(logged[0].kind, "call_denied");
  assert.deepEqual(Object.keys(logged[0].payload).sort(), ["country", "grund", "language"]);
  const serialized = JSON.stringify(logged[0]);
  assert.ok(!/\+\d{6,}/.test(serialized), "keine Rufnummer im geloggten Payload");
  assert.ok(!serialized.includes("t_leak"), "keine tenantId im geloggten Payload");
});

test("das Ablehnungs-Ereignis schweigt bei METRICS_ENABLED=false (GAP-35)", () => {
  const logged = [];
  const metrics = createMetrics({ enabled: false, log: (kind, payload) => logged.push({ kind, payload }) });
  metrics.logCallDenied({ grund: "land", country: "DE", language: "de" });
  assert.equal(logged.length, 0);
});

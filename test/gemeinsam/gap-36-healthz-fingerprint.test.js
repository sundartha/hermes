import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { configFingerprint } from "../../src/utils/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const FAKE_COMMIT = "0123456789abcdef0123456789abcdef01234567";

test("/healthz-Antwort traegt genau {commit, instanz, ok} und keinen Rohwert, keinen 64-Hex-Hash (GAP-36)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      RENDER_GIT_COMMIT: FAKE_COMMIT,
      ALLOWED_COUNTRY_CODES: "+49,+33",
      MCP_AUTH_TOKEN: "sk_test_leakcanary",
    },
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    const raw = await res.text();
    const body = JSON.parse(raw);
    assert.deepEqual(Object.keys(body).sort(), ["commit", "instanz", "ok"]);
    assert.equal(body.ok, true);
    assert.equal(body.commit, FAKE_COMMIT);
    assert.doesNotMatch(raw, /[a-f0-9]{64}/);
    for (const leak of ["+49", "+33", "sk_", "leakcanary", "eur"]) {
      assert.ok(!raw.includes(leak), `Rohwert '${leak}' darf nicht in /healthz auftauchen`);
    }
  } finally {
    await srv.stop();
  }
});

function fingerprintConfig(overrides = {}) {
  return {
    safety: { allowedCountryCodes: ["+49"], maxCallsPerHour: 20, ...overrides.safety },
    billing: {
      paymentCurrency: "eur",
      ...overrides.billing,
    },
    tenancy: { multiTenant: true, ...overrides.tenancy },
  };
}

test("configFingerprint ist deterministisch und 64 Hex-Zeichen (GAP-36)", () => {
  const cfg = fingerprintConfig();
  const a = configFingerprint(cfg);
  const b = configFingerprint(cfg);
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{64}$/);
});

test("jede der vier Achsen aendert den configFingerprint (GAP-36, P7)", () => {
  const base = configFingerprint(fingerprintConfig());
  const variants = [
    fingerprintConfig({ safety: { allowedCountryCodes: ["+49", "+33"] } }),
    fingerprintConfig({ safety: { maxCallsPerHour: 999 } }),
    fingerprintConfig({ tenancy: { multiTenant: false } }),
    fingerprintConfig({ billing: { paymentCurrency: "usd" } }),
  ];
  for (const variant of variants) {
    assert.notEqual(configFingerprint(variant), base, "Achse muss den Hash aendern");
  }
});

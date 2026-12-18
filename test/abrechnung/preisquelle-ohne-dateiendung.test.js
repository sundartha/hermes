import assert from "node:assert/strict";
import { test } from "node:test";

import { COST_LEDGER_MAP } from "../../src/billing/cost-ledger-map.ts";

test("preisquelle-ohne-dateiendung: Outbound nennt callTariffCentsPerMin ohne Dateiendung", () => {
  assert.match(
    COST_LEDGER_MAP.voice_minute_outbound.preisquelle,
    /^callTariffCentsPerMin \(billing\/metering\) ueber/,
  );
});

test("preisquelle-ohne-dateiendung: Inbound nennt Funktion ohne Dateiendung", () => {
  const text = COST_LEDGER_MAP.voice_minute_inbound.preisquelle;
  assert.match(text, /^callTariffCentsPerMin \(billing\/metering\), Inbound-Zweig/);
});

test("preisquelle-ohne-dateiendung: keine Preisquelle nennt metering.js oder cost-truing.js", () => {
  for (const z of Object.values(COST_LEDGER_MAP)) {
    assert.doesNotMatch(z.preisquelle, /metering\.js|cost-truing\.js/);
  }
});

test("preisquelle-ohne-dateiendung: keine Preisquelle nennt die gestrichene Kostenkorrektur", () => {
  for (const [schluessel, z] of Object.entries(COST_LEDGER_MAP)) {
    assert.doesNotMatch(z.preisquelle, /cost-truing/, `${schluessel}: die Kostenkorrektur ist gestrichen, die Preisquelle nennt sie nicht mehr`);
  }
});

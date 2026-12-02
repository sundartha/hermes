import assert from "node:assert/strict";
import { test } from "node:test";

import { COST_LEDGER_MAP } from "../../src/billing/cost-ledger-map.ts";

test("preisquelle-ohne-dateiendung: Outbound nennt callTariffCentsPerMin ohne Dateiendung", () => {
  assert.match(
    COST_LEDGER_MAP.voice_minute_outbound.preisquelle,
    /^callTariffCentsPerMin \(billing\/metering\) ueber/,
  );
});

test("preisquelle-ohne-dateiendung: Inbound nennt Funktion und Ist-Abgleich ohne Dateiendung", () => {
  const text = COST_LEDGER_MAP.voice_minute_inbound.preisquelle;
  assert.match(text, /^callTariffCentsPerMin \(billing\/metering\), Inbound-Zweig/);
  assert.match(text, /Ist-Abgleich \(billing\/cost-truing, ebenfalls richtungsoffen\)/);
});

test("preisquelle-ohne-dateiendung: TTS-Zeile nennt den Ist-Abgleich ohne Dateiendung", () => {
  const treffer = Object.values(COST_LEDGER_MAP).filter((z) =>
    z.preisquelle.includes("Ist-Abgleich (billing/cost-truing, richtungsoffen"),
  );
  assert.equal(treffer.length, 1);
});

test("preisquelle-ohne-dateiendung: keine Preisquelle nennt metering.js oder cost-truing.js", () => {
  for (const z of Object.values(COST_LEDGER_MAP)) {
    assert.doesNotMatch(z.preisquelle, /metering\.js|cost-truing\.js/);
  }
});

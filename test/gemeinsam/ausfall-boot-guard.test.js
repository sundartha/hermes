import { test } from "node:test";
import assert from "node:assert/strict";
import { alertChannelFindings } from "../../src/konfiguration/boot-guard.ts";

test("Verweigert Hermes den Start, weil kein Alarmkanal gesetzt ist, nennt die Meldung OUTAGE_ALERT_WINDOW_MS als Ausweg", () => {
  const [befund] = alertChannelFindings({ outageAlertWindowMs: 3_600_000 });
  assert.equal(befund.fatal, true, "der Befund verhindert den Start");
  assert.match(befund.message, /OUTAGE_ALERT_WINDOW_MS=0/);
});

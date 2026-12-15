import assert from "node:assert/strict";
import { after, test } from "node:test";

import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";

const ZEITGRENZE_MS = 120_000;
const KURZER_TAKT_MS = 50;
const WIEDERHOLUNG_MS = 200;
const TAKTE_NACH_FRIST = Math.ceil(WIEDERHOLUNG_MS / KURZER_TAKT_MS) + 2;
const HOLD_PRAEFIX = "hold:platform_number_in_use:";
const HALT_NUMMER = "+493012345000";
const SEIT = "2026-01-01T00:00:00.000Z";

const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

function takt() {
  return [
    "const takt = Number(process.env.COST_TRUING_SWEEP_INTERVAL_MS);",
    "const echtesIntervall = globalThis.setInterval;",
    "const starts = new Map();",
    "let gemeldet = 0;",
    "function gezaehlt(fn) {",
    "  starts.set(fn, 0);",
    "  return (...args) => {",
    "    starts.set(fn, starts.get(fn) + 1);",
    "    const minimum = Math.min(...starts.values());",
    "    if (minimum > gemeldet) { gemeldet = minimum; console.log(`[takt] minimum=${minimum}`); }",
    "    return fn(...args);",
    "  };",
    "}",
    `globalThis.setInterval = (fn, ms, ...rest) => (ms === takt ? echtesIntervall(gezaehlt(fn), ${KURZER_TAKT_MS}, ...rest) : echtesIntervall(fn, ms, ...rest));`,
  ].join("\n");
}

function haltStand() {
  return seedState({
    tenants: [{ id: "owner", numberReleasePending: true, workosDeletePending: false, suspendedAt: SEIT }],
    numbers: [{ id: "n_halt", tenantId: "owner", status: "active", provider: "telnyx", providerNumberId: "ext_halt", e164: HALT_NUMMER }],
  });
}

const nurHold = (eingang) => eingang.meldungen.filter(({ id }) => id.startsWith(HOLD_PRAEFIX));
const marker = async (srv) => (await srv.leseSpeicher()).outageAlerts.find((alert) => alert.code === `${HOLD_PRAEFIX}n_halt`);
const taktStand = (srv) => Math.max(0, ...[...srv.stdout.matchAll(/\[takt\] minimum=(\d+)/g)].map((treffer) => Number(treffer[1])));

test("eine Hold-Meldung in Zustellung wird in den Takten nach der Wiederholfrist nicht ein zweites Mal gesendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteBetterStackAttrappe({ halten: true });
  geoeffnet.push(eingang.close);
  const env = {
    COST_TRUING_SWEEP_INTERVAL_MS: "61000",
    OUTAGE_ALERT_RETRY_MS: String(WIEDERHOLUNG_MS),
    COST_TRUING_MIN_COVERAGE_PERCENT: "0",
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "60000",
    INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
    BETTERSTACK_ALERT_URL: eingang.url,
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(takt())}`,
  };
  const srv = await starteHermesAufPglite({ env, seed: haltStand() });
  const warteAuf = (bedingung) => srv.warteBis(t, bedingung, [eingang.ereignisse]);
  try {
    await warteAuf(() => nurHold(eingang).length === 1);
    const ziel = taktStand(srv) + TAKTE_NACH_FRIST;
    await warteAuf(() => taktStand(srv) >= ziel);
    assert.equal(nurHold(eingang).length, 1, srv.stdout);
    eingang.freigeben();
    await warteAuf(async () => (await marker(srv))?.reportedAt);
    assert.equal(nurHold(eingang).length, 1);
    assert.equal(nurHold(eingang)[0].status, "alert");
  } finally {
    eingang.freigeben();
    await srv.stop();
  }
});

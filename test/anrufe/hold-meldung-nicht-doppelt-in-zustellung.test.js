import assert from "node:assert/strict";
import { after, test } from "node:test";

import { startServer, seedState, waitUntil } from "../helpers.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";

const FRIST = { timeout: 60_000 };
const KURZER_TAKT_MS = 50;
const TAG_MS = 86_400_000;
const WIEDERHOLUNG_MS = 200;
const TAKTE_NACH_FRIST = Math.ceil(WIEDERHOLUNG_MS / KURZER_TAKT_MS) + 2;
const HOLD_PRAEFIX = "hold:platform_number_in_use:";
const HALT_NUMMER = "+493012345000";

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
  const seit = new Date(Date.now() - 2 * TAG_MS).toISOString();
  const stand = seedState({
    tenants: [{ id: "t_halt", numberReleasePending: true, workosDeletePending: false, suspendedAt: seit }],
    numbers: [{ id: "n_halt", tenantId: "t_halt", status: "active", provider: "telnyx", providerNumberId: "ext_halt", e164: HALT_NUMMER }],
  });
  stand.platformNumberUse = [
    { id: "pnu_halt", e164: HALT_NUMMER, purpose: "outbound_ani", provider: "telnyx", tenantId: null, providerNumberId: null, boundAt: new Date().toISOString(), releasedAt: null, note: null },
  ];
  return stand;
}

const nurHold = (eingang) => eingang.meldungen.filter(({ id }) => id.startsWith(HOLD_PRAEFIX));
const marker = (srv) => srv.readStore().outageAlerts.find((alert) => alert.code === `${HOLD_PRAEFIX}n_halt`);
const warteAuf = (bedingung) => waitUntil(bedingung, { timeoutMs: 30_000 });
const taktStand = (srv) => Math.max(0, ...[...srv.stdout.matchAll(/\[takt\] minimum=(\d+)/g)].map((treffer) => Number(treffer[1])));

test("eine Hold-Meldung in Zustellung wird in den Takten nach der Wiederholfrist nicht ein zweites Mal gesendet", FRIST, async () => {
  const eingang = await starteBetterStackAttrappe({ halten: true });
  geoeffnet.push(eingang.close);
  const env = {
    COST_TRUING_SWEEP_INTERVAL_MS: "61000",
    OUTAGE_ALERT_RETRY_MS: String(WIEDERHOLUNG_MS),
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "60000",
    INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
    BETTERSTACK_ALERT_URL: eingang.url,
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(takt())}`,
  };
  const srv = await startServer({ env, seed: haltStand() });
  try {
    await warteAuf(() => nurHold(eingang).length === 1);
    const ziel = taktStand(srv) + TAKTE_NACH_FRIST;
    await warteAuf(() => taktStand(srv) >= ziel);
    assert.equal(nurHold(eingang).length, 1, srv.stdout);
    eingang.freigeben();
    await warteAuf(() => marker(srv)?.reportedAt);
    assert.equal(nurHold(eingang).length, 1);
    assert.equal(nurHold(eingang)[0].status, "alert");
  } finally {
    eingang.freigeben();
    await srv.stop();
  }
});

import assert from "node:assert/strict";
import { after, test } from "node:test";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";

const ZEITGRENZE_MS = 120_000;
const WIEDERHOLUNG_MS = 200;
const LAUF = "outage-hold-escalation";
const HOLD_PRAEFIX = "hold:platform_number_in_use:";
const HALT_NUMMER = "+493012345000";
const SEIT = "2026-01-01T00:00:00.000Z";

const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

function haltStand() {
  return seedState({
    tenants: [{ id: "owner", numberReleasePending: true, suspendedAt: SEIT }],
    numbers: [{ id: "n_halt", tenantId: "owner", status: "active", provider: "telnyx", providerNumberId: "ext_halt", e164: HALT_NUMMER }],
  });
}

const nurHold = (eingang) => eingang.meldungen.filter(({ id }) => id.startsWith(HOLD_PRAEFIX));
const marker = async (srv) => (await srv.leseSpeicher()).outageAlerts.find((alert) => alert.code === `${HOLD_PRAEFIX}n_halt`);

test("eine Hold-Meldung in Zustellung wird im Lauf nach der Wiederholfrist nicht ein zweites Mal gesendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteBetterStackAttrappe({ halteErste: HOLD_PRAEFIX });
  geoeffnet.push(eingang.close);
  const env = {
    OUTAGE_ALERT_RETRY_MS: String(WIEDERHOLUNG_MS),
    COST_TRUING_MIN_COVERAGE_PERCENT: "0",
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "60000",
    INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
    BETTERSTACK_ALERT_URL: eingang.url,
  };
  const srv = await starteHermesAufTestdatenbank({ env, seed: haltStand() });
  try {
    await srv.hintergrund.anhalten();
    await srv.uhr.anhalten();
    const erstesEnde = srv.hintergrund.starte(LAUF);
    await Promise.race([srv.warteBis(t, () => nurHold(eingang).length === 1, [eingang.ereignisse]), erstesEnde]);
    await srv.uhr.vorstellen(WIEDERHOLUNG_MS);
    await srv.hintergrund.starte(LAUF);
    assert.deepEqual(nurHold(eingang).map(({ status }) => status), ["alert"], "während der Zustellung geht keine zweite Meldung hinaus");
    assert.equal((await marker(srv)).reportedAt, null, "solange Better Stack nicht geantwortet hat, gilt der Halt nicht als gemeldet");
    eingang.freigeben();
    await erstesEnde;
    assert.notEqual((await marker(srv)).reportedAt, null, "nach der Antwort gilt der Halt als gemeldet");
    assert.deepEqual(nurHold(eingang).map(({ status }) => status), ["alert"]);
  } finally {
    eingang.freigeben();
    await srv.stop();
  }
});

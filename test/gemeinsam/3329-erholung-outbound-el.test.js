import { test } from "node:test";
import assert from "node:assert/strict";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor } from "../_iel-inbound-harness.js";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { starteHermesAufTestdatenbankMitAusfallVorab } from "./hilfe-7235-ausfall-vorab.js";

const AUSFALL_CODE = "outbound-el:uebergabe";
const LAUF = "outage-recovery";
const TAG_MS = 86_400_000;
const ZEITGRENZE_MS = 120_000;
const MARKER_SEIT_S = 600;
const ANRUF_ENDE_VOR_S = 120;
const ANRUF_ANZAHL = 3;

const SERVER_ENV = Object.freeze({
  OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: String(TAG_MS),
  OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
});

function gebundenerAusgehenderElAnruf(id) {
  const endedAt = isoVor(ANRUF_ENDE_VOR_S);
  return seedCall({
    id,
    provider: "telnyx",
    twilioSid: `v3:${id}`,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    status: "completed",
    answeredAt: isoVor(ANRUF_ENDE_VOR_S + 1),
    endedAt,
    billedAt: endedAt,
    elevenlabsConversationId: CONV_ID,
    elFallbackAt: null,
    failureReason: null,
  });
}

function offenerMarker() {
  const seit = isoVor(MARKER_SEIT_S);
  return {
    id: "otg_3329",
    code: AUSFALL_CODE,
    firstSeenAt: seit,
    lastSeenAt: seit,
    lastAttemptAt: seit,
    reportedAt: seit,
    deliveredChannels: "better-stack",
    closedAt: null,
  };
}

const MARKER_SQL = "SELECT code, closed_at AS \"closedAt\" FROM outage_alert WHERE code = $1";

async function markerIn(srv) {
  const { rows } = await srv.sql(MARKER_SQL, [AUSFALL_CODE]);
  return rows[0];
}

test(
  "3329-AK1: offener outbound-el-Marker + nur gebundene EL-Anrufe im Fenster -> der Lauf outage-recovery schliesst ihn, und der Betreiber bekommt genau eine Entwarnung und keinen Alarm",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const eingang = await starteBetterStackAttrappe();
    t.after(eingang.close);
    const calls = Array.from({ length: ANRUF_ANZAHL }, (_, i) => gebundenerAusgehenderElAnruf(`call_3329_${i}`));
    const srv = await starteHermesAufTestdatenbankMitAusfallVorab({
      env: { ...SERVER_ENV, BETTERSTACK_ALERT_URL: eingang.url },
      seed: { ...seedState({ calls }), outageAlerts: [offenerMarker()] },
    });
    try {
      await srv.hintergrund.anhalten();
      await srv.hintergrund.starte(LAUF);
      assert.notEqual((await markerIn(srv)).closedAt, null, "der erste Lauf schliesst den Marker");
      await srv.hintergrund.starte(LAUF);
      assert.notEqual((await markerIn(srv)).closedAt, null, "nach dem zweiten Lauf bleibt er geschlossen");
      await eingang.schranke();
      assert.deepEqual(eingang.meldungen.map(({ id, status }) => ({ id, status })), [{ id: AUSFALL_CODE, status: "resolved" }]);
    } finally {
      await srv.stop();
    }
  },
);

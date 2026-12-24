import { test } from "node:test";
import assert from "node:assert/strict";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor } from "../_iel-inbound-harness.js";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "./erfundene-geheimnisse.js";
import { starteHermesAufPgliteMitAusfallVorab } from "./hilfe-7235-ausfall-vorab.js";
import { laufeRunde, sweepTaktVonHand } from "./sweep-takt-von-hand.js";

const AUSFALL_CODE = "outbound-el:uebergabe";
const SWEEP_TAKT_MS = 61_000;
const WEITERE_RUNDEN = 7;
const TAG_MS = 86_400_000;
const ZEITGRENZE_MS = 120_000;
const MARKER_SEIT_S = 600;
const ANRUF_ENDE_VOR_S = 120;
const ANRUF_ANZAHL = 3;
const EINMAL = 1;
const NIE = 0;
const ENTWARNUNG = `[outage] outage_recovered klasse=${AUSFALL_CODE} fehler=0`;
const ALARM_KONSOLE = `outage_alert klasse=${AUSFALL_CODE}`;
const ALARM_AUDIT = new RegExp(`\\[audit\\] outage_alert[^\\n]*\\nklasse=${AUSFALL_CODE}`);

const SERVER_ENV = Object.freeze({
  COST_TRUING_SWEEP_INTERVAL_MS: String(SWEEP_TAKT_MS),
  OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: String(TAG_MS),
  OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
  PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
  NODE_OPTIONS: sweepTaktVonHand(),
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
    lastAttemptAt: null,
    reportedAt: null,
    deliveredChannels: null,
    closedAt: null,
  };
}

const MARKER_SQL = "SELECT code, closed_at AS \"closedAt\" FROM outage_alert WHERE code = $1";

async function markerIn(srv) {
  const { rows } = await srv.sql(MARKER_SQL, [AUSFALL_CODE]);
  return rows[0];
}

const zeilenMit = (text, teil) => text.split("\n").filter((zeile) => zeile.includes(teil));

test(
  "3329-AK1: offener outbound-el-Marker + nur gebundene EL-Anrufe im Fenster -> der Sweep-Takt schliesst ihn mit genau einer Entwarnung und ohne Alarm",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const calls = Array.from({ length: ANRUF_ANZAHL }, (_, i) => gebundenerAusgehenderElAnruf(`call_3329_${i}`));
    const srv = await starteHermesAufPgliteMitAusfallVorab({
      env: SERVER_ENV,
      seed: { ...seedState({ calls }), outageAlerts: [offenerMarker()] },
    });
    try {
      await laufeRunde(t, srv);
      assert.notEqual((await markerIn(srv)).closedAt, null, "der erste Lauf schliesst den Marker");
      for (let nummer = 0; nummer < WEITERE_RUNDEN; nummer++) await laufeRunde(t, srv);
      assert.equal(zeilenMit(srv.stdout, ENTWARNUNG).length, EINMAL, srv.stdout);
      assert.notEqual((await markerIn(srv)).closedAt, null);
      assert.equal(zeilenMit(srv.stdout, ALARM_KONSOLE).length, NIE, srv.stdout);
      assert.doesNotMatch(srv.stdout, ALARM_AUDIT);
    } finally {
      await srv.stop();
    }
  },
);

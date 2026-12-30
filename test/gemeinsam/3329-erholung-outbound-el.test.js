import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor } from "../_iel-inbound-harness.js";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "./erfundene-geheimnisse.js";
import { starteHermesAufTestdatenbankMitAusfallVorab } from "./hilfe-7235-ausfall-vorab.js";

const AUSFALL_CODE = "outbound-el:uebergabe";
const LAUF = "outage-recovery";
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
  OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: String(TAG_MS),
  OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
  PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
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
  "3329-AK1: offener outbound-el-Marker + nur gebundene EL-Anrufe im Fenster -> der Lauf outage-recovery schliesst ihn mit genau einer Entwarnung und ohne Alarm",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const calls = Array.from({ length: ANRUF_ANZAHL }, (_, i) => gebundenerAusgehenderElAnruf(`call_3329_${i}`));
    const srv = await starteHermesAufTestdatenbankMitAusfallVorab({
      env: SERVER_ENV,
      seed: { ...seedState({ calls }), outageAlerts: [offenerMarker()] },
    });
    try {
      await srv.hintergrund.anhalten();
      await srv.hintergrund.starte(LAUF);
      assert.notEqual((await markerIn(srv)).closedAt, null, "der erste Lauf schliesst den Marker");
      await srv.hintergrund.starte(LAUF);
      assert.notEqual((await markerIn(srv)).closedAt, null, "nach dem zweiten Lauf bleibt er geschlossen");
      const ausgabeVollstaendig = once(srv.child, "close");
      await srv.stop();
      await ausgabeVollstaendig;
      assert.equal(zeilenMit(srv.stdout, ENTWARNUNG).length, EINMAL, srv.stdout);
      assert.equal(zeilenMit(srv.stdout, ALARM_KONSOLE).length, NIE, srv.stdout);
      assert.doesNotMatch(srv.stdout, ALARM_AUDIT);
    } finally {
      await srv.stop();
    }
  },
);

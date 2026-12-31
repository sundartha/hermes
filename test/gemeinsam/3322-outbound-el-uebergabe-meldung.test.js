import { before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_OUTBOUND_BOOT_ENV, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufTestdatenbankGesaet } from "./hilfe-7235-saat.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "./erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { gemeinsamerStart } from "./gemeinsamer-start.js";

const OUTBOUND_EL = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
const ZEITGRENZE_MS = 120_000;
const LANGER_TAKT_MS = 60000;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const ENDE_VOR_S = 120;
const FENSTER_MS = 3600000;
const UNERREICHBAR = 100;
const EINMAL = 1;
const MELDUNG_TITEL = "Anruf nicht zustande gekommen";
const AUSFALL_CODE = "outbound-el:uebergabe";
const SCHWELLEN_ENV = Object.freeze({
  OUTAGE_ALERT_WINDOW_MS: String(FENSTER_MS),
  OUTAGE_ALERT_MIN_FAILURES: "3",
  OUTAGE_ALERT_MIN_ATTEMPTS: String(UNERREICHBAR),
  OUTAGE_ALERT_FAIL_SHARE_PERCENT: "100",
  OUTAGE_ALERT_DEBOUNCE_MS: "0",
  OUTAGE_ALERT_RETRY_MS: "0",
});

const ausgehend = (id, extra = {}) =>
  seedCall({ id, provider: "telnyx", twilioSid: `v3:${id}`, maxDurationS: MAX_DAUER_S, costProfile: OUTBOUND_EL, ...extra });
const abgehoben = (id, extra = {}) => {
  const answeredAt = isoVor(FRISCH_S);
  return ausgehend(id, { answeredAt, startedAt: answeredAt, ...extra });
};
const beendet = (id, extra = {}) => {
  const endedAt = isoVor(ENDE_VOR_S);
  return abgehoben(id, { endedAt, billedAt: endedAt, ...extra });
};
const frueherGescheitert = (id) => beendet(id, { status: "failed", elFallbackAt: isoVor(ENDE_VOR_S), failureReason: "el_uebergabe_gescheitert" });
const frueherGebunden = (id) => beendet(id, { status: "completed", elevenlabsConversationId: CONV_ID });
const offenerMarker = () => ({ id: "otg_3322", code: AUSFALL_CODE, firstSeenAt: isoVor(ENDE_VOR_S), lastSeenAt: isoVor(ENDE_VOR_S), lastAttemptAt: null, reportedAt: null, deliveredChannels: null, closedAt: null });

async function mitServer({ calls, outageAlerts = [], env = {} }, run) {
  const el = await starteAnbieterAttrappe();
  const telnyx = await startTelnyxProvisioningMock();
  const betterStack = await starteBetterStackAttrappe();
  const telnyxEnv = { TELNYX_API_BASE: telnyx.url, TELNYX_API_KEY: "KEYtest-3322", TELNYX_ACCOUNT_SID: "acct_3322" };
  const srv = await starteHermesAufTestdatenbankGesaet({
    env: { ...EL_OUTBOUND_BOOT_ENV, PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL, BETTERSTACK_ALERT_URL: betterStack.url, ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(LANGER_TAKT_MS), ...telnyxEnv, ...env },
    seed: { ...seedState({ settings: { allowSummaries: false }, calls }), outageAlerts },
  });
  try {
    await run({ srv, betterStack });
  } finally {
    await srv.stop();
    await betterStack.close();
    await telnyx.close();
    await el.close();
  }
}

const anrufIn = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const meldungenFuer = (stand, id) => stand.notifications.filter((meldung) => meldung.callId === id);
const speicherBis = (t, srv, erfuellt) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return erfuellt(stand) && stand;
  });
const abgerechnet = (t, srv, id) => speicherBis(t, srv, (stand) => Boolean(anrufIn(stand, id)?.billedAt));
const post = (srv, pfad, felder = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(felder).toString() });
const postStatus = (srv, id, status) => post(srv, `/voice/status?callId=${id}`, { CallStatus: status });
const postRueckfall = (srv, id) => post(srv, `/voice/el-rueckfall?${new URLSearchParams({ callId: id, quelle: "frist" })}`);
const vorfaelle = (betterStack) => betterStack.meldungen.map(({ id, status }) => ({ id, status }));

async function scheiternLassen(t, srv, id) {
  await postRueckfall(srv, id);
  await postStatus(srv, id, "completed");
  return abgerechnet(t, srv, id);
}

const UEBERWIEGEND_GEBUNDEN = Object.freeze({
  calls: ["a", "b", "c", "d", "e"].map((suffix) => frueherGebunden(`call_3322_ak3_${suffix}`)),
  outageAlerts: [offenerMarker()],
  env: { ...SCHWELLEN_ENV, OUTAGE_ALERT_MIN_FAILURES: "1" },
});

let gebunden;
before(async (t) => {
  const { calls, ...rest } = UEBERWIEGEND_GEBUNDEN;
  gebunden = await gemeinsamerStart(t, (_kontext, lauf) =>
    mitServer({ calls: [...calls, abgehoben("call_3322_ak1"), abgehoben("call_3322_ak3")], ...rest }, lauf),
  );
}, { timeout: ZEITGRENZE_MS });

test("3322-AK1: gescheiterte Uebergabe eines abgehobenen ausgehenden EL-Auftrags -> genau 1 Meldung, auch nach zweitem completed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = gebunden;
  const id = "call_3322_ak1";
  const stand = await scheiternLassen(t, srv, id);
  assert.equal(anrufIn(stand, id).status, "failed");
  const gemeldet = await speicherBis(t, srv, (s) => meldungenFuer(s, id).length > 0);
  assert.deepEqual(meldungenFuer(gemeldet, id).map(({ title }) => title), [MELDUNG_TITEL]);

  await postStatus(srv, id, "completed");
  await srv.hintergrund.abwarten();
  assert.equal(meldungenFuer(await srv.leseSpeicher(), id).length, EINMAL);
});

test("3322-AK3: im selben Fenster enden ueberwiegend gebundene ausgehende EL-Anrufe -> der Betreiber bekommt keinen Vorfall", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, betterStack } = gebunden;
  await scheiternLassen(t, srv, "call_3322_ak3");
  await srv.hintergrund.abwarten();
  assert.deepEqual(vorfaelle(betterStack), []);
});

test("3322-AK2: gehaeufte gescheiterte ausgehende EL-Uebergaben im Fenster -> der Betreiber bekommt genau 1 Vorfall outbound-el:uebergabe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3322_ak2";
  const calls = [frueherGescheitert("call_3322_ak2_a"), frueherGescheitert("call_3322_ak2_b"), abgehoben(id)];
  await mitServer({ calls, outageAlerts: [offenerMarker()], env: SCHWELLEN_ENV }, async ({ srv, betterStack }) => {
    await scheiternLassen(t, srv, id);
    await srv.hintergrund.abwarten();
    assert.deepEqual(vorfaelle(betterStack), [{ id: AUSFALL_CODE, status: "alert" }]);
  });
});

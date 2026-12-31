import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_OUTBOUND_BOOT_ENV, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const OUTBOUND_EL = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
const INBOUND_EL = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
const ZEITGRENZE_MS = 120_000;
const LANGER_TAKT_MS = 60000;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const ENDE_VOR_S = 120;
const FENSTER_MS = 3600000;
const EINGEHENDE_RUECKFAELLE = 3;
const SIP_VERBOTEN = "403";
const UEBERGABE_EIMER = "outbound-el:uebergabe";
const NOT_PLACED_EIMER = "not-placed:invite-403";
const NOT_PLACED_GRUND = "not-placed:invite-403-D51";

const beendetSeit = () => {
  const endedAt = isoVor(ENDE_VOR_S);
  return { endedAt, billedAt: endedAt };
};

const eingehenderRueckfall = (id) =>
  seedCall({
    id,
    direction: "inbound",
    provider: "telnyx",
    twilioSid: `v3:${id}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: INBOUND_EL,
    status: "failed",
    answeredAt: isoVor(ENDE_VOR_S),
    startedAt: isoVor(ENDE_VOR_S),
    elFallbackAt: isoVor(ENDE_VOR_S),
    failureReason: "el_uebergabe_gescheitert",
    ...beendetSeit(),
  });
const ausgehenderElAnruf = (id, extra = {}) =>
  seedCall({ id, provider: "telnyx", twilioSid: `v3:${id}`, maxDurationS: MAX_DAUER_S, costProfile: OUTBOUND_EL, ...extra });
const abgehobenerElAuftrag = (id) => {
  const answeredAt = isoVor(FRISCH_S);
  return ausgehenderElAnruf(id, { answeredAt, startedAt: answeredAt });
};
const nichtAbgehobenerElAnruf = (id, extra = {}) => ausgehenderElAnruf(id, extra);
const frueherNichtZustandeGekommen = (id) =>
  nichtAbgehobenerElAnruf(id, { status: "failed", failureReason: NOT_PLACED_GRUND, ...beendetSeit() });

async function mitServer({ calls }, run) {
  const eingang = await starteBetterStackAttrappe();
  const el = await starteAnbieterAttrappe();
  const telnyx = await startTelnyxProvisioningMock();
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...EL_OUTBOUND_BOOT_ENV,
      BETTERSTACK_ALERT_URL: eingang.url,
      OUTAGE_ALERT_MIN_FAILURES: "1",
      ELEVENLABS_API_BASE: el.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(LANGER_TAKT_MS),
      OUTAGE_ALERT_WINDOW_MS: String(FENSTER_MS),
      TELNYX_API_BASE: telnyx.url,
      TELNYX_API_KEY: "KEYtest-3330",
      TELNYX_ACCOUNT_SID: "acct_3330",
    },
    seed: { ...seedState({ settings: { allowSummaries: false }, calls }), outageAlerts: [] },
  });
  try {
    await run({ srv, eingang });
  } finally {
    await srv.stop();
    await telnyx.close();
    await el.close();
    await eingang.close();
  }
}

const post = (srv, pfad, felder = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(felder).toString() });
const postRueckfall = (srv, id) => post(srv, `/voice/el-rueckfall?${new URLSearchParams({ callId: id, quelle: "frist" })}`);
async function markerCodes(srv) {
  const { outageAlerts } = await srv.leseSpeicher();
  return outageAlerts.map(({ code }) => code).filter((code) => !code.startsWith("preisliste:"));
}
async function meldungenDesBetreibers(t, { srv, eingang }) {
  await srv.warteBis(t, () => eingang.meldungen.length > 0, [eingang.ereignisse]);
  await srv.hintergrund.abwarten();
  await eingang.schranke();
  return eingang.meldungen.map(({ id, status, text }) => ({ id, status, zahlen: /fehler=\d+ versuche=\d+/.exec(text)?.[0] }));
}

test("3330-AK1: eingehende EL-Rueckfaelle und ein nicht zustande gekommener ausgehender EL-Anruf im Fenster zaehlen nicht zur Klasse outbound-el:uebergabe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3330_ak1";
  const eingehende = Array.from({ length: EINGEHENDE_RUECKFAELLE }, (_, i) => eingehenderRueckfall(`call_3330_ak1_in${i}`));
  const calls = [...eingehende, frueherNichtZustandeGekommen("call_3330_ak1_np"), abgehobenerElAuftrag(id)];
  await mitServer({ calls }, async ({ srv, eingang }) => {
    await postRueckfall(srv, id);
    await post(srv, `/voice/status?callId=${id}`, { CallStatus: "completed" });
    assert.deepEqual(await meldungenDesBetreibers(t, { srv, eingang }), [{ id: UEBERGABE_EIMER, status: "alert", zahlen: "fehler=1 versuche=1" }]);
    assert.deepEqual(await markerCodes(srv), [UEBERGABE_EIMER]);
  });
});

test("3330-AK2: ein nicht abgehobener ausgehender EL-Anruf wird dem Betreiber als not-placed gemeldet, nicht in outbound-el:uebergabe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3330_ak2";
  await mitServer({ calls: [nichtAbgehobenerElAnruf(id)] }, async ({ srv, eingang }) => {
    await post(srv, `/voice/status?callId=${id}`, { CallStatus: "failed", SipHangupCause: SIP_VERBOTEN });
    assert.deepEqual(await meldungenDesBetreibers(t, { srv, eingang }), [{ id: NOT_PLACED_EIMER, status: "alert", zahlen: "fehler=1 versuche=1" }]);
    assert.deepEqual(await markerCodes(srv), [NOT_PLACED_EIMER]);
  });
});

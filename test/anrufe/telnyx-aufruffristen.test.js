import { test } from "node:test";
import assert from "node:assert/strict";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { withFetch } from "../helpers.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-aufruffristen";
process.env.TELNYX_CONNECTION_ID = "conn_aufruffristen";
process.env.TELNYX_ACCOUNT_SID = "acct_aufruffristen";

const { voiceControl, messaging } = await import("../../src/telephony/registry.ts");

const CALL_SID = "call_sid_1";
const CALL_CONTROL_ID = "v3:call-control-1";
const ABSENDER = "+15005550006";
const EMPFAENGER = "+4915112345678";
const ANRUF_STEUERN_FRIST_MS = 8_000;
const SMS_SENDEN_FRIST_MS = 10_000;

function ohneAntwort(run) {
  return mitKurzerFrist(() => withFetch(antwortetNie, run));
}

test("Telnyx-Fristen: antwortet Telnyx auf das Auflegen per TeXML nicht, bricht endCall nach 8 Sekunden ab", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(voiceControl("telnyx").endCall(CALL_SID), { name: "TimeoutError" }),
  );
  assert.deepEqual(fristen, [ANRUF_STEUERN_FRIST_MS]);
});

test("Telnyx-Fristen: antwortet Telnyx auf die Umleitung nicht, bricht redirectCall nach 8 Sekunden ab", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(voiceControl("telnyx").redirectCall(CALL_SID, "https://hermes.test/weiter"), {
      name: "TimeoutError",
    }),
  );
  assert.deepEqual(fristen, [ANRUF_STEUERN_FRIST_MS]);
});

test("Telnyx-Fristen: antwortet Telnyx auf das Auflegen per Call Control nicht, bricht endCallViaCallControl nach 8 Sekunden ab", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(voiceControl("telnyx").endCallViaCallControl(CALL_CONTROL_ID), {
      name: "TimeoutError",
    }),
  );
  assert.deepEqual(fristen, [ANRUF_STEUERN_FRIST_MS]);
});

test("Telnyx-Fristen: antwortet Telnyx auf das Abspielen nicht, bricht playbackStart nach 8 Sekunden ab, ohne zweiten Versuch", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(voiceControl("telnyx").playbackStart(CALL_CONTROL_ID, { audioUrl: "https://hermes.test/ansage.mp3" }), {
      name: "TimeoutError",
    }),
  );
  assert.deepEqual(fristen, [ANRUF_STEUERN_FRIST_MS]);
});

test("Telnyx-Fristen: antwortet Telnyx auf das Waehlen nicht, bricht dialCallControl nach 8 Sekunden ab und waehlt nicht noch einmal", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(voiceControl("telnyx").dialCallControl({ to: EMPFAENGER, from: ABSENDER }), {
      name: "TimeoutError",
    }),
  );
  assert.deepEqual(fristen, [ANRUF_STEUERN_FRIST_MS]);
});

test("Telnyx-Fristen: antwortet Telnyx auf eine SMS nicht, bricht sendSms nach 10 Sekunden ab", async () => {
  const fristen = await ohneAntwort(() =>
    assert.rejects(messaging("telnyx").sendSms({ from: ABSENDER, to: EMPFAENGER, body: "Hallo" }), {
      name: "TimeoutError",
    }),
  );
  assert.deepEqual(fristen, [SMS_SENDEN_FRIST_MS]);
});

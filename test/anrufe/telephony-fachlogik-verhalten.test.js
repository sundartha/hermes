import { test } from "node:test";
import assert from "node:assert/strict";
import {
  callFailureReason,
  failureReasonBase,
  meldetAlsNichtGestartet,
  pollProviderErrorReason,
  providerErrorReason,
  reasonWithoutCarrier,
  startRejectionReason,
} from "../../src/begriffe/failure-reason.ts";
import { findDuplicateOutboundCall } from "../../src/anrufe/call-dedup.ts";

function tabelle(name, faelle, fn) {
  for (const [eingabe, erwartet] of faelle) {
    test(`${name}: ${JSON.stringify(eingabe)}`, () => assert.equal(fn(eingabe), erwartet));
  }
}

tabelle(
  "callFailureReason Status",
  [
    [undefined, null],
    [{}, null],
    [{ status: "" }, null],
    [{ status: "completed" }, null],
    [{ status: "no-answer" }, "no-answer"],
    [{ status: "busy" }, "busy"],
    [{ status: "canceled" }, "canceled"],
    [{ status: "in-progress" }, "in-progress"],
    [{ status: "failed" }, "failed"],
    [{ status: "failed", diagnostics: {} }, "failed"],
    [{ status: "failed", diagnostics: { sipHangupCause: "603", hangupSource: "callee", callDurationS: 12 } }, "unreachable:invite-603"],
  ],
  callFailureReason,
);

tabelle(
  "callFailureReason SIP-Code bei failed",
  [
    [399, "failed:399"],
    [400, "result-unknown:invite-400"],
    [401, "not-placed:invite-401"],
    [403, "not-placed:invite-403"],
    [404, "unreachable:invite-404"],
    [407, "not-placed:invite-407"],
    [481, "result-unknown:invite-481"],
    [480, "unreachable:invite-480"],
    [486, "unreachable:invite-486"],
    [499, "result-unknown:invite-499"],
    [500, "not-placed:invite-500"],
    [599, "not-placed:invite-599"],
    [600, "result-unknown:invite-600"],
    [603, "unreachable:invite-603"],
    [699, "result-unknown:invite-699"],
    [700, "failed:700"],
    ["486", "unreachable:invite-486"],
    ["abc", "failed:abc"],
    ["", "failed"],
    [null, "failed"],
  ],
  (sipHangupCause) => callFailureReason({ status: "failed", diagnostics: { sipHangupCause } }),
);

tabelle(
  "callFailureReason Kanalgrenze",
  [
    [[403, "channel_limit"], "at-capacity:invite-403"],
    [[500, "Channel-Limit exceeded"], "at-capacity:invite-500"],
    [[401, "channel limit"], "at-capacity:invite-401"],
    [[486, "channel_limit"], "unreachable:invite-486"],
    [[600, "channel_limit"], "result-unknown:invite-600"],
    [[undefined, "channel_limit"], "at-capacity:invite"],
    [[undefined, "channellimit"], "failed"],
    [[undefined, 5], "failed"],
    [[403, 5], "not-placed:invite-403"],
  ],
  ([sipHangupCause, hangupCause]) =>
    callFailureReason({ status: "failed", diagnostics: { sipHangupCause, hangupCause } }),
);

tabelle(
  "failureReasonBase",
  [
    [null, null],
    [undefined, null],
    ["", null],
    ["not-placed:start-401", "not-placed"],
    ["failed", "failed"],
    ["a:b:c", "a"],
    ["a:b\nc", "a"],
  ],
  failureReasonBase,
);

tabelle(
  "meldetAlsNichtGestartet",
  [
    ["not-placed:invite-403", true],
    ["at-capacity", true],
    ["at-capacity:start-429", true],
    ["unreachable:invite-404", false],
    ["result-unknown:poll-timeout", false],
    ["failed", false],
    [null, false],
  ],
  meldetAlsNichtGestartet,
);

tabelle(
  "reasonWithoutCarrier",
  [
    [null, null],
    ["", null],
    ["not-placed:invite-403-D12", "not-placed:invite-403"],
    ["not-placed:invite-403", "not-placed:invite-403"],
    ["x-D1", "x-D1"],
    ["x-D123", "x-D123"],
    ["D12-x", "D12-x"],
    ["a-D12b", "a-D12b"],
  ],
  reasonWithoutCarrier,
);

tabelle(
  "startRejectionReason",
  [
    [undefined, "result-unknown:start-no-status"],
    ["abc", "result-unknown:start-no-status"],
    [399, "result-unknown:start-no-status"],
    [600, "result-unknown:start-no-status"],
    [400, "not-placed:start-400"],
    [401, "not-placed:start-401"],
    ["404", "not-placed:start-404"],
    [428, "not-placed:start-428"],
    [429, "at-capacity:start-429"],
    ["429", "at-capacity:start-429"],
    [430, "not-placed:start-430"],
    [499, "not-placed:start-499"],
    [500, "result-unknown:start-500"],
    ["503", "result-unknown:start-503"],
    [599, "result-unknown:start-599"],
  ],
  startRejectionReason,
);

tabelle(
  "providerErrorReason",
  [
    [null, null],
    [undefined, null],
    ["text", null],
    [{ reason: "SIP Status: 486 Busy Here" }, "unreachable:invite-486"],
    [{ reason: "sip status:404" }, "unreachable:invite-404"],
    [{ reason: "SIP Status: 403 Forbidden D35" }, "not-placed:invite-403-D35"],
    [{ reason: "SIP Status: 404 D355" }, "unreachable:invite-404"],
    [{ reason: "SIP Status: 404 xD35" }, "unreachable:invite-404"],
    [{ reason: "sip status: 401" }, "not-placed:invite-401"],
    [{ reason: "sip status: 403", code: 403 }, "not-placed:invite-403"],
    [{ reason: "sip status: 407" }, "not-placed:invite-407"],
    [{ reason: "sip status: 503" }, "not-placed:invite-503"],
    [{ reason: "sip status: 403 channel limit" }, "at-capacity:invite-403"],
    [{ reason: "sip status: 503 channel limit" }, "at-capacity:invite-503"],
    [{ reason: "sip status: 486 channel_limit" }, "unreachable:invite-486"],
    [{ reason: "sip status: 700", code: 502 }, "result-unknown:provider-502"],
    [{ reason: "sip status: 399", code: 502 }, "result-unknown:provider-502"],
    [{ reason: "kein Code", code: 503 }, "result-unknown:provider-503"],
    [{ reason: 5, code: "502" }, "result-unknown:provider-502"],
    [{ code: 399 }, "result-unknown:provider"],
    [{ code: 600 }, "result-unknown:provider"],
    [{}, "result-unknown:provider"],
  ],
  providerErrorReason,
);

tabelle(
  "pollProviderErrorReason",
  [
    [502, "result-unknown:poll-provider-502"],
    ["503", "result-unknown:poll-provider-503"],
    [400, "result-unknown:poll-provider-400"],
    [599, "result-unknown:poll-provider-599"],
    [399, "result-unknown:poll-provider"],
    [600, "result-unknown:poll-provider"],
    [undefined, "result-unknown:poll-provider"],
  ],
  pollProviderErrorReason,
);

const NOW = Date.parse("2026-05-01T12:00:00.000Z");
const vorMs = (ms) => new Date(NOW - ms).toISOString();
const ausgehend = (id, to, startedAt) => ({ id, to, startedAt, direction: "outbound" });
const eingehend = (id, to, startedAt) => ({ ...ausgehend(id, to, startedAt), direction: "inbound" });

const ZIEL = "+491701234567";
const doppelt = (anrufe, to = ZIEL) => findDuplicateOutboundCall(anrufe, { to, nowMs: NOW })?.id ?? null;

test("Doppelanruf: Ein Anruf an dieselbe Nummer gilt bis genau 180 Sekunden nach seinem Start als doppelt, danach nicht mehr", () => {
  assert.equal(doppelt([ausgehend("rand", ZIEL, vorMs(180_000))]), "rand");
  assert.equal(doppelt([ausgehend("alt", ZIEL, vorMs(180_001))]), null);
  assert.equal(doppelt([ausgehend("zukunft", ZIEL, vorMs(-5000))]), "zukunft");
});

test("Doppelanruf: Ein eingehender Anruf und ein Anruf an eine andere Nummer zaehlen nicht als doppelt", () => {
  assert.equal(doppelt([eingehend("ein", ZIEL, vorMs(10))]), null);
  assert.equal(doppelt([ausgehend("andere", "+491709999999", vorMs(10))]), null);
});

test("Doppelanruf: Ein Anruf ohne lesbaren Startzeitpunkt zaehlt nicht als doppelt", () => {
  for (const startedAt of ["quatsch", "", null]) assert.equal(doppelt([ausgehend("unlesbar", ZIEL, startedAt)]), null, JSON.stringify(startedAt));
});

test("Doppelanruf: Ohne laufende Anrufe oder ohne lesbare Zielnummer gibt es keinen Treffer", () => {
  for (const anrufe of [[], null, {}]) assert.equal(doppelt(anrufe), null, JSON.stringify(anrufe));
  const ohneZiel = [ausgehend("leer", "", vorMs(10)), ausgehend("zahl", 4917, vorMs(10)), ausgehend("fehlt", null, vorMs(10))];
  for (const to of ["", 4917, null]) assert.equal(doppelt(ohneZiel, to), null, JSON.stringify(to));
});

test("Doppelanruf: Laufen mehrere Anrufe an dieselbe Nummer, gilt der zuletzt gestartete, bei gleicher Zeit der letzte der Liste", () => {
  const alt = ausgehend("alt", ZIEL, vorMs(60_000));
  const mitte = ausgehend("mitte", ZIEL, vorMs(30_000));
  const neu = ausgehend("neu", ZIEL, vorMs(1000));
  const ebensoNeu = ausgehend("ebensoNeu", ZIEL, vorMs(1000));
  assert.equal(doppelt([alt, neu, mitte]), "neu");
  assert.equal(doppelt([neu, alt, mitte]), "neu");
  assert.equal(doppelt([mitte, alt]), "mitte");
  assert.equal(doppelt([neu, ebensoNeu]), "ebensoNeu");
});

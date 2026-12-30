import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";

const SEED_FROM = "+15005550006";
const SEED_TO = "+4915112345678";

const postSpeakEvent = (srv, callId, body) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const postLifecycle = (srv, callId, fields) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });

const ZEITGRENZE_MS = 120_000;

const anrufBis = (t, srv, callId, predicate) =>
  srv.warteBis(t, async () => {
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === callId);
    return call && predicate(call) && call;
  });

test("/voice/status: Telnyx speak_failed -> [voice/speak]-Log, PII-frei, kein Lifecycle-Effekt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [seedCall({ id: "sp_failed", provider: "telnyx", status: "active" })],
    }),
  });
  try {
    const r = await postSpeakEvent(srv, "sp_failed", {
      data: { event_type: "call.speak.failed", payload: { status: "failed" } },
    });
    assert.equal(r.status, 200);

    await srv.warteBis(t, () => /\[voice\/speak\][^\n]*"callId":"sp_failed"/.test(srv.stdout));
    const line = srv.stdout
      .split("\n")
      .find((l) => l.includes("[voice/speak]") && l.includes('"callId":"sp_failed"'));
    const ev = JSON.parse(line.slice(line.indexOf("{")));
    assert.equal(ev.provider, "telnyx");
    assert.equal(ev.outcome, "failed");
    assert.equal(ev.reason, "failed");

    assert.ok(
      !srv.stdout.match(/\[voice\/status\][^\n]*"callId":"sp_failed"/),
      `speak_failed darf keine [voice/status]-Zeile erzeugen:\n${srv.stdout}`,
    );

    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === "sp_failed");
    assert.equal(call.status, "active");
    assert.equal(call.answeredAt, null);
    assert.equal(call.endedAt, null);

    assert.ok(!line.includes(SEED_FROM), `From-Nummer im Log (PII): ${line}`);
    assert.ok(!line.includes(SEED_TO), `To-Nummer im Log (PII): ${line}`);
  } finally {
    await srv.stop();
  }
});

test("/voice/status: Regression - Telnyx-Lifecycle (completed) endet den Call weiterhin", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [seedCall({ id: "sp_lifecycle", provider: "telnyx", status: "active" })],
    }),
  });
  try {
    const r = await postLifecycle(srv, "sp_lifecycle", {
      CallStatus: "completed",
      CallDuration: "30",
    });
    assert.equal(r.status, 200);
    const call = await anrufBis(t, srv, "sp_lifecycle", (c) => c.status === "completed");
    assert.ok(call.endedAt, "completed: endedAt muss gesetzt sein");
  } finally {
    await srv.stop();
  }
});

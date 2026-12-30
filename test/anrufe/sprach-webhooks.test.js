import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const BEKANNTE_STATUSFAELLE = 5;
const LANGER_ROHTEXT = 60;

const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const ZEITGRENZE_MS = 120_000;
const ENDET_NICHT_WAEHREND_DES_TESTS_S = 3600;

const SEED_FROM = "+15005550006";
const SEED_TO = "+4915112345678";

function pruefeOhneRufnummern(logZeilen) {
  for (const zeile of logZeilen) {
    assert.ok(!zeile.includes(SEED_FROM), `From-Nummer im Log (PII): ${zeile}`);
    assert.ok(!zeile.includes(SEED_TO), `To-Nummer im Log (PII): ${zeile}`);
  }
}

const laufenderAnruf = (id, angaben = { provider: "telnyx" }) =>
  seedCall({ id, status: "active", maxDurationS: ENDET_NICHT_WAEHREND_DES_TESTS_S, ...angaben });

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [
        laufenderAnruf("st_tnx_done"),
        laufenderAnruf("st_tnx_ans"),
        laufenderAnruf("st_tnx_unk"),
        laufenderAnruf("st_tnx_unk_dur"),
        laufenderAnruf("st_default_prog", {}),
        laufenderAnruf("st_tnx_hangup"),
        laufenderAnruf("st_tnx_hangup_dirty"),
        laufenderAnruf("st_tnx_noanswer"),
        laufenderAnruf("st_twilio_alt", { provider: "altanbieter" }),
        laufenderAnruf("st_nach_twilio"),
      ],
    }),
  });
}, { timeout: ZEITGRENZE_MS });

after(() => srv?.stop());

const standWenn = (pruefung) => async () => {
  const gelesen = await srv.leseSpeicher();
  return pruefung(gelesen) && gelesen;
};

async function statusEvent(t, callId) {
  const statusZeile = new RegExp(`\\[voice/status\\][^\\n]*"callId":"${callId}"`);
  await srv.warteBis(t, () => statusZeile.test(srv.stdout));
  const line = srv.stdout
    .split("\n")
    .find((zeile) => zeile.includes("[voice/status]") && zeile.includes(`"callId":"${callId}"`));
  return JSON.parse(line.slice(line.indexOf("{")));
}

const postStatus = (callId, fields) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });

const storedCall = (store, callId) => store.calls.find((call) => call.id === callId);

test("/voice/status provider-bewusst: Telnyx-Lifecycle + Diagnose + Store-Effekt + PII-frei", { timeout: ZEITGRENZE_MS }, async (t) => {
  let antwort = await postStatus("st_unknown_xyz", {
    CallStatus: "completed",
    CallDuration: "99",
  });
  assert.equal(antwort.status, HTTP_OK);

  antwort = await postStatus("st_tnx_done", { CallStatus: "completed", CallDuration: "45" });
  assert.equal(antwort.status, HTTP_OK);
  let ev = await statusEvent(t, "st_tnx_done");
  assert.equal(ev.provider, "telnyx");
  assert.equal(ev.status, "completed");
  assert.deepEqual(ev.diagnostics, { callDurationS: 45 });

  antwort = await postStatus("st_tnx_ans", { CallStatus: "answered" });
  assert.equal(antwort.status, HTTP_OK);
  ev = await statusEvent(t, "st_tnx_ans");
  assert.equal(ev.provider, "telnyx");
  assert.deepEqual(ev.diagnostics, {});

  antwort = await postStatus("st_tnx_unk", { CallStatus: "ringing" });
  assert.equal(antwort.status, HTTP_OK);
  ev = await statusEvent(t, "st_tnx_unk");
  assert.equal(ev.status, "ringing");
  assert.deepEqual(ev.diagnostics, {});

  antwort = await postStatus("st_tnx_unk_dur", {
    CallStatus: "ringing",
    CallDuration: "12",
  });
  assert.equal(antwort.status, HTTP_OK);
  ev = await statusEvent(t, "st_tnx_unk_dur");
  assert.deepEqual(ev.diagnostics, { callDurationS: 12 });

  antwort = await postStatus("st_default_prog", { CallStatus: "in-progress" });
  assert.equal(antwort.status, HTTP_OK);
  ev = await statusEvent(t, "st_default_prog");
  assert.equal(ev.provider, "telnyx", "Call ohne provider faellt bewusst auf DEFAULT_PROVIDER");
  assert.equal((await postStatus("st_tnx_unk_dur", { CallStatus: "completed" })).status, HTTP_OK);
  await srv.warteBis(t, standWenn((store) => storedCall(store, "st_tnx_unk_dur").endedAt));

  const calls = Object.fromEntries((await srv.leseSpeicher()).calls.map((anruf) => [anruf.id, anruf]));
  assert.equal(calls.st_tnx_done.status, "completed");
  assert.ok(calls.st_tnx_done.endedAt, "completed: endedAt muss gesetzt sein");
  assert.equal(calls.st_tnx_ans.answeredAt, null, "answered im Statusrueckruf setzt answeredAt nicht, das Abheben zaehlt allein aus call.answered bzw. der Annahme durch Hermes");
  assert.equal(calls.st_tnx_ans.status, "active");
  assert.equal(calls.st_default_prog.answeredAt, null, "in-progress im Statusrueckruf setzt answeredAt nicht");
  assert.equal(calls.st_tnx_unk.answeredAt, null);
  assert.equal(calls.st_tnx_unk.status, "active");

  assert.ok(
    !srv.stdout.includes('"callId":"st_unknown_xyz"'),
    `Unbekannter Call darf keine [voice/status]-Zeile erzeugen:\n${srv.stdout}`,
  );

  const statusLines = srv.stdout.split("\n").filter((zeile) => zeile.includes("[voice/status]"));
  assert.ok(
    statusLines.length >= BEKANNTE_STATUSFAELLE,
    "alle bekannten Faelle muessen geloggt sein",
  );
  pruefeOhneRufnummern(statusLines);
});

test("/voice/status Telnyx: Hangup-Ursache wird PII-frei als Diagnose geloggt", { timeout: ZEITGRENZE_MS }, async (t) => {
  let antwort = await postStatus("st_tnx_hangup", {
    CallStatus: "completed",
    CallDuration: "30",
    HangupCause: "normal_clearing",
    HangupSource: "callee",
    SipHangupCause: "486",
  });
  assert.equal(antwort.status, HTTP_OK);
  let ev = await statusEvent(t, "st_tnx_hangup");
  assert.equal(ev.provider, "telnyx");
  assert.equal(ev.status, "completed");
  assert.deepEqual(ev.diagnostics, {
    callDurationS: 30,
    hangupCause: "normal_clearing",
    hangupSource: "callee",
    sipHangupCause: "486",
  });

  const dirty = `+491511234 ${"x".repeat(LANGER_ROHTEXT)}`;
  antwort = await postStatus("st_tnx_hangup_dirty", {
    CallStatus: "failed",
    HangupCause: dirty,
    HangupSource: "Erika Mustermann",
    SipHangupCause: "603",
  });
  assert.equal(antwort.status, HTTP_OK);
  ev = await statusEvent(t, "st_tnx_hangup_dirty");
  assert.deepEqual(ev.diagnostics, { sipHangupCause: "603" });
  assert.ok(
    !srv.stdout.includes("491511234"),
    `Unsauberes Hangup-Feld darf nicht ins Log: ${srv.stdout}`,
  );
  assert.ok(
    !srv.stdout.includes("Erika Mustermann"),
    `Mehrwort-Freitext darf nicht ins Log: ${srv.stdout}`,
  );

  antwort = await postStatus("st_tnx_noanswer", {
    CallStatus: "no-answer",
    SipHangupCause: "487",
  });
  assert.equal(antwort.status, HTTP_OK);
  await statusEvent(t, "st_tnx_noanswer");
  await srv.warteBis(t, standWenn((store) => storedCall(store, "st_tnx_noanswer").endedAt));

  const calls = Object.fromEntries((await srv.leseSpeicher()).calls.map((anruf) => [anruf.id, anruf]));
  assert.ok(calls.st_tnx_hangup.endedAt, "completed: endedAt muss gesetzt sein");
  assert.ok(calls.st_tnx_hangup_dirty.endedAt, "failed: endedAt muss gesetzt sein");
  assert.equal(calls.st_tnx_noanswer.failureReason, "no-answer", "no-answer: Status gewinnt");
  assert.equal(
    calls.st_tnx_hangup_dirty.failureReason,
    "unreachable:invite-603",
    "failed + SIP 603 -> unreachable:invite-603 (sipBase, S2-1)",
  );
  assert.ok(calls.st_tnx_hangup.failureReason == null, "completed: kein failureReason");
});

test("BEFUND (Charakterisierung): /voice/status bei Altdaten-Call mit provider altanbieter -> 503, Call bleibt unberuehrt, der Fehler steht im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = await postStatus("st_twilio_alt", {
    CallStatus: "completed",
    CallDuration: "45",
  });
  assert.equal(antwort.status, HTTP_NICHT_ERREICHBAR);
  await srv.warteBis(t, () => /Provider 'altanbieter' fuer Port 'webhookEvents' nicht unterstuetzt/.test(srv.stdout));

  const danach = await postStatus("st_nach_twilio", {
    CallStatus: "completed",
    CallDuration: "5",
  });
  assert.equal(danach.status, HTTP_OK);
  const store = await srv.warteBis(
    t,
    standWenn((zustand) => storedCall(zustand, "st_nach_twilio").status === "completed"),
  );

  const twilioCall = storedCall(store, "st_twilio_alt");
  assert.equal(twilioCall.provider, "altanbieter");
  assert.equal(twilioCall.status, "active");
  assert.equal(twilioCall.endedAt, null);
  assert.equal(twilioCall.answeredAt, null);
  assert.ok(
    !srv.stdout.includes('"callId":"st_twilio_alt"'),
    `Twilio-Altcall darf keine [voice/status]-Zeile erzeugen:\n${srv.stdout}`,
  );
});

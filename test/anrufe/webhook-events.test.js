import { test } from "node:test";
import assert from "node:assert/strict";
import { telnyxWebhookEvents } from "../../src/telephony/adapters/telnyx/webhook-events.js";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { SPEAK_OUTCOME } from "../../src/telephony/adapters/telnyx/speak-events.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";

test("Telnyx parseLifecycleEvent: CallDuration + Hangup-Diagnose PII-frei, sanitisiert", () => {
  assert.deepEqual(
    telnyxWebhookEvents.parseLifecycleEvent({
      CallStatus: "completed",
      CallDuration: "45",
      HangupCause: "normal_clearing",
      HangupSource: "caller",
      SipHangupCause: "200",
    }),
    {
      status: "completed",
      diagnostics: { callDurationS: 45, hangupCause: "normal_clearing", hangupSource: "caller", sipHangupCause: "200" },
    },
  );
});

test("Telnyx parseLifecycleEvent: Garbage-CallDuration -> kein callDurationS-Feld", () => {
  const out = telnyxWebhookEvents.parseLifecycleEvent({ CallStatus: "completed", CallDuration: "abc" });
  assert.deepEqual(out, { status: "completed", diagnostics: {} });
});

test("Telnyx parseLifecycleEvent: unsauberes HangupCause (Leerzeichen/zu lang) -> kein Feld (SAFE_CAUSE_TOKEN)", () => {
  const out = telnyxWebhookEvents.parseLifecycleEvent({
    CallStatus: "completed",
    HangupCause: "free text with spaces",
  });
  assert.equal(out.diagnostics.hangupCause, undefined);
  const tooLong = telnyxWebhookEvents.parseLifecycleEvent({
    CallStatus: "completed",
    HangupCause: "x".repeat(49),
  });
  assert.equal(tooLong.diagnostics.hangupCause, undefined);
});

test("Telnyx parseSpeakOutcome: Delegation an parseSpeakEvent (call.speak.failed-Envelope)", () => {
  const ev = { data: { event_type: "call.speak.failed", payload: { status: "failed" } } };
  assert.deepEqual(telnyxWebhookEvents.parseSpeakOutcome(ev), { outcome: SPEAK_OUTCOME.FAILED, reason: "failed" });
});

test("webhookEvents('telnyx') -> telnyxWebhookEvents; unbekannter Provider wirft fail-closed", () => {
  assert.equal(webhookEvents(PROVIDER.TELNYX), telnyxWebhookEvents);
  assert.throws(() => webhookEvents("twilio"), /nicht unterstuetzt/);
});

test("3365-K8: Call-Control-Ereignisse werden anbieterneutral gelesen, Unbekanntes und Fehlformen ergeben kein Ereignis", () => {
  const koerper = (typ) => ({ data: { event_type: typ, payload: { call_control_id: "cc_1" } } });
  const tabelle = [
    [koerper("call.answered"), "abgehoben", "cc_1"],
    [koerper("call.hangup"), "aufgelegt", "cc_1"],
    [koerper("call.playback.ended"), "wiedergabe_ende", "cc_1"],
    [koerper("call.initiated"), "angelegt", "cc_1"],
    [koerper("call.cost"), null, "cc_1"],
    [{ data: { event_type: "call.answered" } }, "abgehoben", null],
    [{ data: {} }, null, null],
    [{}, null, null],
    [undefined, null, null],
  ];
  for (const [eingabe, ereignis, bein] of tabelle)
    assert.deepEqual(telnyxWebhookEvents.parseCallControlEvent(eingabe), { ereignis, callControlId: bein }, JSON.stringify(eingabe));
});

const MIT_LEITUNG = { call_control_id: "cc_1", connection_id: "trunk_1", from: "+4930555000111", to: "+4915112340011" };
const ABGEHOBEN = { ereignis: "abgehoben", callControlId: "cc_1" };

for (const [fall, nutzlast, erwartet] of [
  ["Verbindung und beide Nummern", MIT_LEITUNG, { ...ABGEHOBEN, verbindung: "trunk_1", von: "+4930555000111", an: "+4915112340011" }],
  ["ohne Verbindung fehlt das Feld", { ...MIT_LEITUNG, connection_id: undefined }, { ...ABGEHOBEN, von: "+4930555000111", an: "+4915112340011" }],
  ["was kein Text ist, fehlt", { ...MIT_LEITUNG, connection_id: 5, from: null, to: {} }, ABGEHOBEN],
])
  test(`Eine Telnyx-Meldung nennt, über welche Verbindung und zwischen welchen Nummern telefoniert wird: ${fall}`, () => {
    assert.deepEqual(telnyxWebhookEvents.parseCallControlEvent({ data: { event_type: "call.answered", payload: nutzlast } }), erwartet);
  });

for (const { fall, gemeldet, gelesen } of [
  { fall: "nur Ursache und SIP-Code", gemeldet: { hangup_cause: "timeout", sip_hangup_cause: "480" }, gelesen: { hangupCause: "timeout", sipHangupCause: "480" } },
  { fall: "nur der SIP-Code", gemeldet: { sip_hangup_cause: "603" }, gelesen: { sipHangupCause: "603" } },
  { fall: "nur die Ursache", gemeldet: { hangup_cause: "timeout" }, gelesen: { hangupCause: "timeout" } },
  { fall: "nur wer aufgelegt hat", gemeldet: { hangup_source: "callee" }, gelesen: { hangupSource: "callee" } },
  { fall: "ein Text mit Leerzeichen oder Semikolon fehlt", gemeldet: { hangup_cause: "x y", hangup_source: "y;z" }, gelesen: {} },
  { fall: "eine Rufnummer fehlt", gemeldet: { hangup_source: "+4915112399871" }, gelesen: {} },
  { fall: "eine Zahl statt eines Textes fehlt", gemeldet: { sip_hangup_cause: 480 }, gelesen: {} },
])
  test(`Eine Telnyx-Meldung nennt, warum aufgelegt wurde: ${fall}`, () => {
    const meldung = { data: { event_type: "call.hangup", payload: { call_control_id: "cc_1", ...gemeldet } } };
    assert.deepEqual(telnyxWebhookEvents.parseCallControlEvent(meldung), { ereignis: "aufgelegt", callControlId: "cc_1", ...gelesen });
  });

for (const { fall, typ, start_time, occurred_at, gewaehltUm } of [
  { fall: "die Meldung über die Wahl selbst zählt mit ihrer eigenen Zeit", typ: "call.initiated", occurred_at: "2026-12-29T12:00:02.000Z", gewaehltUm: "2026-12-29T12:00:02.000Z" },
  { fall: "beim Abheben zählt der genannte Beginn, nicht das Abheben", typ: "call.answered", start_time: "2026-12-29T12:00:02.000Z", occurred_at: "2026-12-29T12:00:15.000Z", gewaehltUm: "2026-12-29T12:00:02.000Z" },
  { fall: "beim Abheben ohne Beginn ist er unbekannt", typ: "call.answered", occurred_at: "2026-12-29T12:00:15.000Z", gewaehltUm: undefined },
  { fall: "beim Abheben mit unlesbarem Beginn ist er unbekannt", typ: "call.answered", start_time: "gestern", occurred_at: "2026-12-29T12:00:15.000Z", gewaehltUm: undefined },
  { fall: "beim Auflegen zählt der genannte Beginn, nicht das Auflegen", typ: "call.hangup", start_time: "2026-12-29T12:00:02.000Z", occurred_at: "2026-12-29T12:00:40.000Z", gewaehltUm: "2026-12-29T12:00:02.000Z" },
  { fall: "beim Auflegen ohne Beginn ist er unbekannt", typ: "call.hangup", occurred_at: "2026-12-29T12:00:40.000Z", gewaehltUm: undefined },
])
  test(`Eine Telnyx-Meldung nennt, wann gewählt wurde: ${fall}`, () => {
    const meldung = { data: { event_type: typ, occurred_at, payload: { call_control_id: "cc_1", start_time } } };
    assert.equal(telnyxWebhookEvents.parseCallControlEvent(meldung).gewaehltUm, gewaehltUm);
  });

for (const [schreibweise, Timestamp, gemeldetUm] of [
  ["nach ISO", "2026-01-15T10:30:00.123Z", "2026-01-15T10:30:00.123Z"],
  ["mit Leerzeichen und Mikrosekunden", "2026-01-15 10:30:00.123456Z", "2026-01-15T10:30:00.123Z"],
  ["nach RFC 2822", "Thu, 15 Jan 2026 10:30:00 +0000", "2026-01-15T10:30:00.000Z"],
  ["als unlesbares Wort", "gestern", undefined],
  ["gar nicht", undefined, undefined],
])
  test(`Telnyx nennt in der Statusmeldung den Zeitpunkt ${schreibweise}: gemeldet ist ${gemeldetUm}`, () => {
    assert.equal(telnyxWebhookEvents.parseLifecycleEvent({ CallStatus: "completed", Timestamp }).gemeldetUm, gemeldetUm);
  });

test("Telnyx parseLifecycleEvent: Ursache als Zahl, Array, Objekt, null -> kein Feld; Text wird getrimmt", () => {
  for (const wert of [5, ["x"], { a: 1 }, null, undefined]) {
    const { diagnostics } = telnyxWebhookEvents.parseLifecycleEvent({ CallStatus: "completed", HangupCause: wert });
    assert.equal("hangupCause" in diagnostics, false);
  }
  const { diagnostics } = telnyxWebhookEvents.parseLifecycleEvent({ HangupCause: " normal_clearing " });
  assert.equal(diagnostics.hangupCause, "normal_clearing");
});

const kostenmeldung = (felder) => ({
  data: {
    event_type: "call.cost",
    payload: { call_control_id: "cc_a", status: "success", total_cost: "0.0421", cost_parts: [{ currency: "USD" }], ...felder },
  },
});
const betrag = (kostenMikroUsd) => ({ betraege: [{ bein: "cc_a", kostenMikroUsd }], fehlend: 0 });
const KEIN_BETRAG = { betraege: [], fehlend: 1 };
const formular = (betraege) => ({ CallbackSource: "call-cost-events", CallSid: "v3:anruf", CallStatus: "completed", ...betraege });

for (const [fall, meldung, erwartet] of [
  ["0.0421 USD sind 42.100 Mikro-USD", kostenmeldung({}), betrag(42_100)],
  ["0 ist ein gültiger Betrag", kostenmeldung({ total_cost: "0" }), betrag(0)],
  ["ein Betrag als Zahl gilt wie der Text", kostenmeldung({ total_cost: 0.0421 }), betrag(42_100)],
  ["ohne Kostenteile gilt USD", kostenmeldung({ cost_parts: undefined }), betrag(42_100)],
  ["mit leeren Kostenteilen gilt USD", kostenmeldung({ cost_parts: [] }), betrag(42_100)],
  ["ohne Betrag fehlt er", kostenmeldung({ total_cost: undefined }), KEIN_BETRAG],
  ["der Betrag null fehlt", kostenmeldung({ total_cost: null }), KEIN_BETRAG],
  ["ein leerer Betrag fehlt", kostenmeldung({ total_cost: "" }), KEIN_BETRAG],
  ["ein negativer Betrag fehlt", kostenmeldung({ total_cost: "-0.01" }), KEIN_BETRAG],
  ["ein Betrag, der keine Zahl ist, fehlt", kostenmeldung({ total_cost: "abc" }), KEIN_BETRAG],
  ["nennt ein Kostenteil EUR, fehlt der Betrag", kostenmeldung({ cost_parts: [{ currency: "USD" }, { currency: "EUR" }] }), KEIN_BETRAG],
  ["mit Status error fehlt der Betrag, auch wenn einer dabeisteht", kostenmeldung({ status: "error" }), KEIN_BETRAG],
  ["ohne Leitungskennung fehlt der Betrag", kostenmeldung({ call_control_id: undefined }), KEIN_BETRAG],
  ["mit leerer Leitungskennung fehlt der Betrag", kostenmeldung({ call_control_id: "" }), KEIN_BETRAG],
  ["mit Leitungskennung null fehlt der Betrag", kostenmeldung({ call_control_id: null }), KEIN_BETRAG],
  ["mit einer Zahl als Leitungskennung fehlt der Betrag", kostenmeldung({ call_control_id: 5 }), KEIN_BETRAG],
  ["mit einem Objekt als Leitungskennung fehlt der Betrag", kostenmeldung({ call_control_id: {} }), KEIN_BETRAG],
  ["ohne Inhalt fehlt der Betrag", { data: { event_type: "call.cost" } }, KEIN_BETRAG],
  ["ein Auflegen ist keine Kostenmeldung", { data: { event_type: "call.hangup", payload: { call_control_id: "cc_a" } } }, null],
  [
    "ein Formular nennt je Leitung einen Betrag",
    formular({ "CallCost[v3:a]": "0.0052", "CallCost[v3:b]": "0.0014" }),
    { betraege: [{ bein: "v3:a", kostenMikroUsd: 5_200 }, { bein: "v3:b", kostenMikroUsd: 1_400 }], fehlend: 0 },
  ],
  ["0 im Formular ist ein gültiger Betrag", formular({ "CallCost[cc_a]": "0" }), betrag(0)],
  [
    "ein leerer Betrag im Formular fehlt, der andere bleibt",
    formular({ "CallCost[cc_a]": "0.0052", "CallCost[cc_b]": "" }),
    { betraege: [{ bein: "cc_a", kostenMikroUsd: 5_200 }], fehlend: 1 },
  ],
  ["ein negativer Betrag im Formular fehlt", formular({ "CallCost[cc_a]": "-0.01" }), KEIN_BETRAG],
  ["ein Betrag im Formular, der keine Zahl ist, fehlt", formular({ "CallCost[cc_a]": "abc" }), KEIN_BETRAG],
  ["ein Betrag im Formular ohne Leitungskennung fehlt", formular({ "CallCost[]": "0.0052" }), KEIN_BETRAG],
  ["ein Formular ohne Betrag zählt einmal als fehlend", formular({}), KEIN_BETRAG],
  [
    "die Ende-Meldung eines eingehenden Anrufs ist keine Kostenmeldung",
    { CallbackSource: "call-progress-events", CallSid: "v3:anruf", CallStatus: "completed" },
    null,
  ],
  ["ein leerer Rumpf ist keine Kostenmeldung", {}, null],
  ["ein fehlender Rumpf ist keine Kostenmeldung", undefined, null],
])
  test(`Kostenmeldung von Telnyx: ${fall}`, () => {
    assert.deepEqual(telnyxWebhookEvents.parseKostenmeldung(meldung), erwartet);
  });

const OHNE_AUSSAGE = { ereignis: null, callControlId: null };

for (const { fall, meldung, erwartet } of [
  { fall: "JSON null sagt nichts aus", meldung: null, erwartet: OHNE_AUSSAGE },
  { fall: "ein bloßer Text sagt nichts aus", meldung: "x", erwartet: OHNE_AUSSAGE },
  { fall: "data null sagt nichts aus", meldung: { data: null }, erwartet: OHNE_AUSSAGE },
  { fall: "data als Text sagt nichts aus", meldung: { data: "x" }, erwartet: OHNE_AUSSAGE },
  {
    fall: "ein Auflegen neben statt in data zählt nicht",
    meldung: { event_type: "call.hangup", payload: { call_control_id: "cc_1" } },
    erwartet: OHNE_AUSSAGE,
  },
  {
    fall: "ein Auflegen neben einem unlesbaren data zählt nicht",
    meldung: { data: "x", event_type: "call.hangup", payload: { call_control_id: "cc_1" } },
    erwartet: OHNE_AUSSAGE,
  },
  { fall: "ein Auflegen mit payload null nennt keine Leitung", meldung: { data: { event_type: "call.hangup", payload: null } }, erwartet: { ereignis: "aufgelegt", callControlId: null } },
  { fall: "ein Auflegen mit Text als payload nennt keine Leitung", meldung: { data: { event_type: "call.hangup", payload: "x" } }, erwartet: { ereignis: "aufgelegt", callControlId: null } },
  {
    fall: "ein Auflegen in einer Liste zählt als Auflegen",
    meldung: { data: { event_type: ["call.hangup"], payload: { call_control_id: "cc_1" } } },
    erwartet: { ereignis: "aufgelegt", callControlId: "cc_1" },
  },
  {
    fall: "eine Zahl als Leitungskennung bleibt erhalten",
    meldung: { data: { event_type: "call.hangup", payload: { call_control_id: 5 } } },
    erwartet: { ereignis: "aufgelegt", callControlId: 5 },
  },
])
  test(`Steuer-Meldung von Telnyx in unerwarteter Form: ${fall}`, () => {
    assert.deepEqual(telnyxWebhookEvents.parseCallControlEvent(meldung), erwartet);
  });

for (const { fall, meldung, erwartet } of [
  { fall: "eine leere Meldung nennt keinen Status", meldung: {}, erwartet: { status: undefined, diagnostics: {} } },
  { fall: "ein bloßer Text nennt keinen Status", meldung: "x", erwartet: { status: undefined, diagnostics: {} } },
  { fall: "eine Liste nennt keinen Status", meldung: [], erwartet: { status: undefined, diagnostics: {} } },
  { fall: "der Status null bleibt null", meldung: { CallStatus: null }, erwartet: { status: null, diagnostics: {} } },
  {
    fall: "ein doppelt gesendeter Status bleibt eine Liste",
    meldung: { CallStatus: ["completed", "busy"] },
    erwartet: { status: ["completed", "busy"], diagnostics: {} },
  },
  {
    fall: "die Dauer als Zahl gilt wie der Text",
    meldung: { CallStatus: "completed", CallDuration: 45 },
    erwartet: { status: "completed", diagnostics: { callDurationS: 45 } },
  },
  {
    fall: "bei doppelt gesendeter Dauer gilt die erste",
    meldung: { CallStatus: "completed", CallDuration: ["45", "46"] },
    erwartet: { status: "completed", diagnostics: { callDurationS: 45 } },
  },
])
  test(`Statusmeldung von Telnyx in unerwarteter Form: ${fall}`, () => {
    assert.deepEqual(telnyxWebhookEvents.parseLifecycleEvent(meldung), erwartet);
  });

for (const meldung of [null, undefined])
  test(`Statusmeldung von Telnyx: ist der Rumpf ${meldung}, scheitert das Lesen, statt einen Anruf ohne Status zu melden`, () => {
    assert.throws(() => telnyxWebhookEvents.parseLifecycleEvent(meldung));
  });

for (const { fall, meldung, erwartet } of [
  { fall: "JSON null ist keine Kostenmeldung", meldung: null, erwartet: null },
  { fall: "data als Text ist keine Kostenmeldung", meldung: { data: "x" }, erwartet: null },
  {
    fall: "Kosten neben statt in data sind keine Kostenmeldung",
    meldung: { event_type: "call.cost", payload: { call_control_id: "cc_a", total_cost: "0.0421" } },
    erwartet: null,
  },
  { fall: "ein Kostenereignis in einer Liste ist keine Kostenmeldung", meldung: { data: { event_type: ["call.cost"] } }, erwartet: null },
  { fall: "mit payload null fehlt der Betrag", meldung: { data: { event_type: "call.cost", payload: null } }, erwartet: KEIN_BETRAG },
  { fall: "mit Text als Kostenteilen fehlt der Betrag", meldung: kostenmeldung({ cost_parts: "x" }), erwartet: KEIN_BETRAG },
  { fall: "mit einem Kostenteil null fehlt der Betrag", meldung: kostenmeldung({ cost_parts: [null] }), erwartet: KEIN_BETRAG },
  { fall: "mit einer Zahl als Status fehlt der Betrag", meldung: kostenmeldung({ status: 5 }), erwartet: KEIN_BETRAG },
  { fall: "ein Formular mit unlesbarem data zählt trotzdem", meldung: formular({ data: "x", "CallCost[cc_a]": "0.0421" }), erwartet: betrag(42_100) },
  { fall: "ein doppelt gesendeter Betrag im Formular fehlt", meldung: formular({ "CallCost[cc_a]": ["0.0052", "0.0014"] }), erwartet: KEIN_BETRAG },
])
  test(`Kostenmeldung von Telnyx in unerwarteter Form: ${fall}`, () => {
    assert.deepEqual(telnyxWebhookEvents.parseKostenmeldung(meldung), erwartet);
  });

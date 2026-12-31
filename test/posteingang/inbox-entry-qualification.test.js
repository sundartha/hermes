import { test } from "node:test";
import assert from "node:assert/strict";
import { qualifiesAsInboxEntry } from "../../src/posteingang/inbox-entry.ts";
import { seedCall } from "../helpers.js";

const AT = "2026-01-01T00:00:00Z";
const caller = (text) => ({ role: "caller", text, at: AT });
const agent = (text) => ({ role: "agent", text, at: AT });
const GREETING = agent("Hallo, hier ist der KI-Assistent von Jonas Beispiel.");
const ON = { allowSummaries: true };
const OFF = { allowSummaries: false };

const inbound = (over = {}) =>
  seedCall({ direction: "inbound", from: "+4915112345678", to: "+15005550006", status: "completed", ...over });

const ANLIEGEN = "Ich wollte fragen, ob Sie Donnerstag Zeit haben";

const KOMMT_IN_DEN_POSTEINGANG = [
  ["mit zwei kurzen echten Antworten", inbound({ transcript: [GREETING, caller("Ja."), caller("Donnerstag.")] })],
  ["mit einem langen Satz vor dem Auflegen", inbound({ transcript: [GREETING, caller(ANLIEGEN)] })],
  ["mit zwei Antworten aus je zwei Zeichen", inbound({ transcript: [GREETING, caller("ok"), caller("ja")] })],
  ["mit einer Antwort aus genau 12 Zeichen", inbound({ transcript: [GREETING, caller("Termine bald")] })],
];

for (const [fall, call] of KOMMT_IN_DEN_POSTEINGANG) {
  test(`Ein Anruf ${fall} kommt in den Posteingang`, () => {
    assert.equal(qualifiesAsInboxEntry(call, ON), true);
  });
}

const KOMMT_NICHT_IN_DEN_POSTEINGANG = [
  ["bei dem der Anrufer sofort auflegt", inbound({ transcript: [GREETING] }), ON],
  ["mit nichts als Rauschen (.)", inbound({ transcript: [GREETING, caller(".")] }), ON],
  ["mit einem einzelnen Füllwort (aeh)", inbound({ transcript: [GREETING, caller("aeh")] }), ON],
  ["mit einem einzelnen Füllwort (mh)", inbound({ transcript: [GREETING, caller("mh")] }), ON],
  ["mit einem einzelnen ok", inbound({ transcript: [GREETING, caller("ok")] }), ON],
  ["mit einem einzelnen ja zwischen Leerzeichen", inbound({ transcript: [GREETING, caller(" ja ")] }), ON],
  ["mit einer Antwort aus 11 Zeichen", inbound({ transcript: [GREETING, caller("Termine bal")] }), ON],
  ["mit einer Antwort aus 11 Zeichen und Rauschen", inbound({ transcript: [GREETING, caller("Termine bal"), caller(".")] }), ON],
  ["mit einer Anruferzeile ohne Text und einem ok", inbound({ transcript: [{ role: "caller" }, caller("ok")] }), ON],
  ["mit zwei Anruferzeilen nur aus Leerzeichen", inbound({ transcript: [caller(" ".repeat(5)), caller(" ".repeat(5))] }), ON],
  ["in dem nur der Agent spricht", inbound({ transcript: [GREETING, agent("Noch da?"), agent("Hallo?")] }), ON],
  ["mit leerem Transkript", inbound({ transcript: [] }), ON],
  ["ohne Transkript", inbound({ transcript: undefined }), ON],
  ["der technisch scheitert", inbound({ status: "failed", transcript: [GREETING, caller(ANLIEGEN)] }), ON],
  ["der abgebrochen wird", inbound({ status: "cancelled", transcript: [GREETING, caller(ANLIEGEN)] }), ON],
  ["den Hermes selbst führt (ausgehend)", inbound({ direction: "outbound", transcript: [GREETING, caller(ANLIEGEN)] }), ON],
  ["bei abgeschalteten Zusammenfassungen", inbound({ transcript: [GREETING, caller(ANLIEGEN)] }), OFF],
  ["ohne Einstellungen des Kunden", inbound({ transcript: [GREETING, caller(ANLIEGEN)] }), undefined],
];

for (const [fall, call, settings] of KOMMT_NICHT_IN_DEN_POSTEINGANG) {
  test(`Ein Anruf ${fall} kommt nicht in den Posteingang`, () => {
    assert.equal(qualifiesAsInboxEntry(call, settings), false);
  });
}

test("INBOX-Raender: ein fehlender Anruf qualifiziert nicht und wirft nicht", () => {
  assert.equal(qualifiesAsInboxEntry(null, ON), false);
  assert.equal(qualifiesAsInboxEntry(undefined, ON), false);
});

test("INBOX-Raender: leere Zeilen im Transkript werden uebersprungen, die uebrigen zaehlen", () => {
  const call = inbound({ transcript: [null, caller("Ja."), null, caller("Donnerstag.")] });
  assert.equal(qualifiesAsInboxEntry(call, ON), true);
});

test("INBOX-Raender: Leerraum um den Text zaehlt nicht zur Zeichenschwelle", () => {
  const gepolstert = `${" ".repeat(7)}ja${" ".repeat(7)}`;
  assert.equal(qualifiesAsInboxEntry(inbound({ transcript: [caller(gepolstert)] }), ON), false);
});

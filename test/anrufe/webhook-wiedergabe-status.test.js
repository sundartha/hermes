import { test } from "node:test";
import assert from "node:assert/strict";
import { webhookEvents } from "../../src/telephony/registry.ts";

const FAELLE = [
  ["Status vorhanden", { data: { payload: { status: "completed" } } }, "completed"],
  ["anderer Status", { data: { payload: { status: "file_not_found" } } }, "file_not_found"],
  ["Status fehlt", { data: { payload: {} } }, null],
  ["Payload fehlt", { data: {} }, null],
  ["Daten fehlen", {}, null],
  ["kein Koerper", undefined, null],
];

test("Telnyx Wiedergabe-Status: nur ein vorhandener Status wird gelesen, fehlende Teile ergeben null", () => {
  for (const [name, koerper, erwartet] of FAELLE) {
    assert.equal(webhookEvents("telnyx").parseWiedergabeStatus(koerper), erwartet, name);
  }
});

for (const { fall, meldung, status } of [
  { fall: "JSON null nennt keinen Status", meldung: null, status: null },
  { fall: "data null nennt keinen Status", meldung: { data: null }, status: null },
  { fall: "data als Text nennt keinen Status", meldung: { data: "x" }, status: null },
  { fall: "payload null nennt keinen Status", meldung: { data: { payload: null } }, status: null },
  { fall: "payload als Text nennt keinen Status", meldung: { data: { payload: "x" } }, status: null },
  { fall: "ein Status neben statt in data zählt nicht", meldung: { payload: { status: "completed" } }, status: null },
  { fall: "eine Zahl als Status bleibt erhalten", meldung: { data: { payload: { status: 5 } } }, status: 5 },
  { fall: "ein Objekt als Status zählt nicht", meldung: { data: { payload: { status: { wert: "completed" } } } }, status: null },
  { fall: "eine Liste als Status zählt nicht", meldung: { data: { payload: { status: ["completed"] } } }, status: null },
  { fall: "ein Wahrheitswert als Status zählt nicht", meldung: { data: { payload: { status: true } } }, status: null },
])
  test(`Wiedergabe-Meldung von Telnyx in unerwarteter Form: ${fall}`, () => {
    assert.equal(webhookEvents("telnyx").parseWiedergabeStatus(meldung), status);
  });

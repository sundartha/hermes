import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const ABGEHOBEN_IN_DER_ZEILE = "2020-03-04T05:06:07.000Z";

const { store, db, runner } = await makePgTestStore();
const andereInstanz = makePgStore(runner);
await andereInstanz.init();

async function anrufMitGescheitertemAbheben(t) {
  const call = store.createCall({ direction: "outbound", from: "+4915799990081", to: "+4915799990082", goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(call.id);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${call.id}' AND OLD.answered_at IS NULL AND NEW.answered_at IS NOT NULL` });
  await assert.rejects(store.markAnswered(call.id), { message: stoerung.meldung }, "wer das Abheben meldet, erfaehrt, dass es nicht gespeichert ist");
  await stoerung.beheben();
  return call.id;
}

async function zeile(callId) {
  const { rows } = await db.query("SELECT answered_at, ended_at FROM call WHERE id = $1", [callId]);
  return rows[0];
}

test("Kopie gelöscht (7a): ließ sich das Abheben nicht speichern, trägt das Ende den Zeitpunkt nach, damit das Gespräch abgerechnet werden kann", async (t) => {
  const callId = await anrufMitGescheitertemAbheben(t);
  assert.equal((await zeile(callId)).answered_at, null, "Vorbedingung: das Abheben steht nicht in der Zeile");
  await store.recordCostProfile(callId, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI);
  const beendet = await store.endCallRecord(callId);
  const { answered_at: abgehoben, ended_at: ende } = await zeile(callId);
  assert.notEqual(abgehoben, null, "nach dem Ende steht der Zeitpunkt des Abhebens in der Zeile");
  assert.ok(abgehoben <= ende, `abgehoben (${abgehoben}) liegt nicht nach dem Ende (${ende})`);
  assert.equal(beendet.answeredAt, abgehoben, "das Ergebnis des Endes nennt denselben Zeitpunkt wie die Zeile");
});

test("Kopie gelöscht (7b): steht inzwischen ein Abhebezeitpunkt in der Zeile, überschreibt das Ende ihn nicht", async (t) => {
  const callId = await anrufMitGescheitertemAbheben(t);
  await db.query("UPDATE call SET answered_at = $2 WHERE id = $1", [callId, ABGEHOBEN_IN_DER_ZEILE]);
  await store.endCallRecord(callId);
  assert.equal((await zeile(callId)).answered_at, ABGEHOBEN_IN_DER_ZEILE);
});

test("Kopie gelöscht (7c): beendet eine andere Instanz den Anruf, erfindet sie keinen Abhebezeitpunkt", async (t) => {
  const callId = await anrufMitGescheitertemAbheben(t);
  const beendet = await andereInstanz.endCallRecord(callId);
  const { answered_at: abgehoben, ended_at: ende } = await zeile(callId);
  assert.notEqual(ende, null, "Vorbedingung: die andere Instanz hat den Anruf beendet");
  assert.equal(abgehoben, null);
  assert.equal(beendet.answeredAt, null);
});

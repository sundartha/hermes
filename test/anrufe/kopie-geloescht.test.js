import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const ABGEHOBEN_IN_DER_ZEILE = "2020-03-04T05:06:07.000Z";

const { store, db, runner } = await makePgTestStore();
const andereInstanz = makePgStore(runner);
await andereInstanz.init();

async function gespeicherterAnruf() {
  const call = store.createCall({ direction: "outbound", from: "+4915799990081", to: "+4915799990082", goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(call.id);
  return call.id;
}

const stoereSpeichernDesAbhebens = (t, callId) =>
  stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${callId}' AND OLD.answered_at IS NULL AND NEW.answered_at IS NOT NULL` });

async function anrufMitGescheitertemAbheben(t, abgehobenUm) {
  const callId = await gespeicherterAnruf();
  const stoerung = await stoereSpeichernDesAbhebens(t, callId);
  await assert.rejects(store.markAnswered(callId, abgehobenUm), { message: stoerung.meldung }, "wer das Abheben meldet, erfaehrt, dass es nicht gespeichert ist");
  await stoerung.beheben();
  return callId;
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

test("Ließ sich das Abheben nicht speichern und übernimmt Hermes den Anruf danach erneut, stehen seine Gesprächsminuten trotzdem auf der Rechnung", async (t) => {
  const callId = await anrufMitGescheitertemAbheben(t, "2020-03-04T10:00:00.000Z");
  await store.attachActiveCall(callId);
  await store.setCallEndedAt(callId, "completed", "2020-03-04T10:01:30.000Z");
  const { rows } = await db.query("SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'", [callId]);
  assert.deepEqual(rows, [{ minuten: 2 }], "90 Sekunden Gespräch sind genau eine Buchung über 2 Minuten");
});

const ERGEBNISSE_VOR_DEM_ENDE = [
  { ergebnis: "die Zählung der Betonungsmarken", speichern: (callId) => store.recordElDetectorCounts(callId, { elTags: 2, elB1: 1 }) },
  { ergebnis: "der vereinbarte Betrag", speichern: (callId) => store.recordProviderCollectedFields(callId, { amount: "49.90", currency: "EUR" }) },
  {
    ergebnis: "die bestätigte Zeitzone",
    speichern: (callId) => store.merkeBestaetigteZeitzone(callId, { timezone: "Europe/Berlin", origin: "elevenlabs_data_collection", confirmedAt: "2020-03-04T10:01:00.000Z" }),
  },
];

for (const { ergebnis, speichern } of ERGEBNISSE_VOR_DEM_ENDE) {
  test(`Ließ sich das Abheben nicht speichern und wird vor dem Ende noch ${ergebnis} gespeichert, stehen die Gesprächsminuten trotzdem auf der Rechnung`, async (t) => {
    const callId = await anrufMitGescheitertemAbheben(t, "2020-03-04T10:00:00.000Z");
    await speichern(callId);
    await store.setCallEndedAt(callId, "completed", "2020-03-04T10:01:30.000Z");
    const { rows } = await db.query("SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'", [callId]);
    assert.deepEqual(rows, [{ minuten: 2 }], "90 Sekunden Gespräch sind genau eine Buchung über 2 Minuten");
  });
}

test("Beendet eine andere Instanz den Anruf, gilt er hier nicht mehr als laufend, auch wenn danach noch seine Gesprächskennung gespeichert wird", async () => {
  const beendet = await gespeicherterAnruf();
  const laufend = await gespeicherterAnruf();
  await andereInstanz.endCallRecord(beendet);
  await store.recordElevenlabsConversationId(beendet, "conv_nach_dem_ende");
  const giltAlsLaufend = store.bewachteAnrufe().map((anruf) => anruf.id).filter((id) => [beendet, laufend].includes(id));
  assert.deepEqual(giltAlsLaufend, [laufend], "nur der nicht beendete Anruf gilt noch als laufend");
});

test("Bewacht eine andere Instanz den Anruf und lässt sich sein Abheben nicht speichern, erfährt der Melder den Fehler der Datenbank", async (t) => {
  const callId = await gespeicherterAnruf();
  assert.equal(andereInstanz.anrufHierBewacht(callId), false, "Vorbedingung: die meldende Instanz bewacht den Anruf nicht");
  const stoerung = await stoereSpeichernDesAbhebens(t, callId);
  await assert.rejects(andereInstanz.markAnswered(callId), { message: stoerung.meldung });
});

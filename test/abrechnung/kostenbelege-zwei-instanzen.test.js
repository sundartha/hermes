import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/billing/kostenarten.ts";
import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_beleg_a";
const ANDERER = "tenant_beleg_b";
const ZEILEN_SQL = `SELECT call_id, traeger, reife, betrag_mikro_cents::int AS betrag, nachreifbar
  FROM call_cost_evidence ORDER BY call_id, traeger`;
const SIP = KOSTENART.TELNYX_SIP;
const EL = KOSTENART.ELEVENLABS_CONVAI;

function anrufAnlegen(store, tenantId) {
  return store.createCall({ direction: "outbound", from: "+49123", to: "+49456", tenantId }).id;
}

async function zweiInstanzen({ bKenntAnruf = true } = {}) {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  const callId = anrufAnlegen(a, MANDANT);
  const fremderCall = anrufAnlegen(a, ANDERER);
  await a.drainFlushes();
  const b = makePgStore(runner);
  await b.init();
  if (bKenntAnruf) await b.leseCall(callId);
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, b, runner, db, callId, fremderCall, zeilen };
}

const belegt = (traeger, betrag) => ({
  traeger,
  reife: REIFE.BELEGT,
  betragMikroCents: betrag,
  waehrung: "EUR",
  quelle: "test",
});

test("Instanz B liest den Kostenbeleg, den Instanz A bucht, ohne Neustart", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  const bereich = speicherBereiche(b).kostenbelege;
  assert.deepEqual(await bereich.callCostEvidence(callId), []);
  a.recordCallCostEvidence({ callId, ...belegt(SIP, 1234) });
  await a.drainFlushes();
  const gelesen = await bereich.callCostEvidence(callId);
  assert.deepEqual(
    gelesen.map((zeile) => [zeile.traeger, zeile.reife, zeile.betragMikroCents]),
    [[SIP, REIFE.BELEGT, 1234]],
  );
});

test("Instanz B liest den Beleg zu einem Anruf, den sie selbst nie geladen hat, ohne Neustart", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  a.recordCallCostEvidence({ callId, ...belegt(EL, 77) });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => zeile.betragMikroCents), [77]);
});

test("Das Speichern einer Instanz mit veralteter Kopie loescht keinen Beleg der anderen Instanz", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  a.recordCallCostEvidence({ callId, ...belegt(SIP, 500) });
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 500, nachreifbar: true }]);
});

test("Eine Instanz mit veralteter Kopie setzt einen belegten Beleg nicht auf erwartet zurueck", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await b.drainFlushes();
  a.recordCallCostEvidence({ callId, ...belegt(SIP, 900) });
  await a.drainFlushes();
  b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 900, nachreifbar: true }]);
});

test("Der Bereich bucht auf der veralteten Instanz keinen Rueckschritt gegen den Beleg der anderen", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  const bereich = speicherBereiche(b).kostenbelege;
  await bereich.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  a.recordCallCostEvidence({ callId, ...belegt(SIP, 700) });
  await a.drainFlushes();
  await assert.rejects(
    bereich.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.VORLAEUFIG, betragMikroCents: 5, waehrung: "EUR" }),
    /Reife-Rueckschritt 'belegt' -> 'vorlaeufig'/,
  );
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 700, nachreifbar: true }]);
});

test("Ein spaeterer Fortschritt von Instanz B ersetzt die Reife der Zeile von Instanz A in derselben Zeile", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.ERWARTET });
  await a.drainFlushes();
  await speicherBereiche(b).kostenbelege.recordCallCostEvidence({ callId, ...belegt(EL, 42) });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: EL, reife: REIFE.BELEGT, betrag: 42, nachreifbar: true }]);
  const bei = await speicherBereiche(a).kostenbelege.callCostEvidence(callId);
  assert.equal(bei[0].reife, REIFE.BELEGT);
});

test("Ein nicht mehr nachreifbarer Beleg wird von der anderen Instanz nicht wieder nachreifbar", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.VORLAEUFIG, betragMikroCents: 10, waehrung: "EUR", nachreifbar: false });
  await a.drainFlushes();
  b.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.BELEGT, betragMikroCents: 20, waehrung: "EUR", nachreifbar: true });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: EL, reife: REIFE.BELEGT, betrag: 20, nachreifbar: false }]);
});

test("Ein endgueltig unbeschaffbarer Beleg behaelt seine Werte, wenn dieselbe Reife nochmals geschrieben wird", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  const unbeschaffbar = { traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR };
  a.recordCallCostEvidence({ callId, ...unbeschaffbar, betragMikroCents: 11, waehrung: "EUR" });
  await a.drainFlushes();
  b.recordCallCostEvidence({ callId, ...unbeschaffbar, betragMikroCents: 99, waehrung: "EUR" });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [
    { call_id: callId, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR, betrag: 11, nachreifbar: true },
  ]);
});

test("Eine unbeschaffbare Zeile wird nicht mehr auf belegt gehoben", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await a.drainFlushes();
  b.recordCallCostEvidence({ callId, ...belegt(EL, 5) });
  await b.drainFlushes();
  assert.deepEqual((await zeilen()).map((zeile) => zeile.reife), [REIFE.STRUKTURELL_UNBESCHAFFBAR]);
});

test("Ein unbekannter Anruf hat keine Belege und das Nachladen wirft nicht", async () => {
  const { b } = await zweiInstanzen();
  assert.deepEqual(await speicherBereiche(b).kostenbelege.callCostEvidence("call_gibt_es_nicht"), []);
});

test("Faellt die Datenbank beim Nachladen aus, liest die Instanz ihre Kopie weiter", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  b.recordCallCostEvidence({ callId, ...belegt(SIP, 31) });
  await b.drainFlushes();
  const meldungen = mock.method(console, "error", () => {});
  const heil = runner.withClient;
  runner.withClient = () => Promise.reject(new Error("db weg"));
  try {
    const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
    assert.deepEqual(gelesen.map((zeile) => zeile.betragMikroCents), [31]);
    const [erste] = meldungen.mock.calls;
    assert.deepEqual(erste.arguments, ["[pg] kostenbelege fehlgeschlagen:", "db weg"]);
  } finally {
    runner.withClient = heil;
    meldungen.mock.restore();
  }
});

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/begriffe/kostenarten.ts";
import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_beleg_a";
const ANDERER = "tenant_beleg_b";
const ZEILEN_SQL = `SELECT call_id, traeger, reife, betrag_mikro_cents::int AS betrag, nachreifbar
  FROM call_cost_evidence ORDER BY call_id, traeger`;
const SIP = KOSTENART.TELNYX_SIP;
const EL = KOSTENART.ELEVENLABS_CONVAI;

async function anrufAnlegen(store, tenantId) {
  const { id } = store.createCall({ direction: "outbound", from: "+49123", to: "+49456", tenantId });
  await store.persistCall(id);
  return id;
}

async function zweiInstanzen({ bKenntAnruf = true } = {}) {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  const callId = await anrufAnlegen(a, MANDANT);
  const fremderCall = await anrufAnlegen(a, ANDERER);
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
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 1234) });
  await a.drainFlushes();
  const gelesen = await bereich.callCostEvidence(callId);
  assert.deepEqual(
    gelesen.map((zeile) => [zeile.traeger, zeile.reife, zeile.betragMikroCents]),
    [[SIP, REIFE.BELEGT, 1234]],
  );
});

test("Instanz B liest den Beleg zu einem Anruf, den sie selbst nie geladen hat, ohne Neustart", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  await a.recordCallCostEvidence({ callId, ...belegt(EL, 77) });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => zeile.betragMikroCents), [77]);
});

test("Das Speichern der anderen Instanz loescht keinen Beleg", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 500) });
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 500, nachreifbar: true }]);
});

test("Eine Instanz, die zuletzt erwartet geschrieben hat, setzt den belegten Beleg der anderen nicht zurueck, sondern bekommt den Rueckschritt gemeldet", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 900) });
  await assert.rejects(
    b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET }),
    /Reife-Rueckschritt 'belegt' -> 'erwartet'/,
  );
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 900, nachreifbar: true }]);
});

test("Der Bereich bucht auf der anderen Instanz keinen Rueckschritt gegen den Beleg der ersten", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  const bereich = speicherBereiche(b).kostenbelege;
  await bereich.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 700) });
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
  await a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.ERWARTET });
  await a.drainFlushes();
  await speicherBereiche(b).kostenbelege.recordCallCostEvidence({ callId, ...belegt(EL, 42) });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: EL, reife: REIFE.BELEGT, betrag: 42, nachreifbar: true }]);
  const bei = await speicherBereiche(a).kostenbelege.callCostEvidence(callId);
  assert.equal(bei[0].reife, REIFE.BELEGT);
});

test("Ein nicht mehr nachreifbarer Beleg wird von der anderen Instanz nicht wieder nachreifbar", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.VORLAEUFIG, betragMikroCents: 10, waehrung: "EUR", nachreifbar: false });
  await a.drainFlushes();
  await b.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.BELEGT, betragMikroCents: 20, waehrung: "EUR", nachreifbar: true });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: EL, reife: REIFE.BELEGT, betrag: 20, nachreifbar: false }]);
});

test("Ein endgueltig unbeschaffbarer Beleg behaelt seine Werte, wenn dieselbe Reife nochmals geschrieben wird", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  const unbeschaffbar = { traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR };
  await a.recordCallCostEvidence({ callId, ...unbeschaffbar, betragMikroCents: 11, waehrung: "EUR" });
  await a.drainFlushes();
  await b.recordCallCostEvidence({ callId, ...unbeschaffbar, betragMikroCents: 99, waehrung: "EUR" });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [
    { call_id: callId, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR, betrag: 11, nachreifbar: true },
  ]);
});

test("Eine unbeschaffbare Zeile wird von der anderen Instanz nicht mehr auf belegt gehoben, der Versuch meldet den Rueckschritt", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await assert.rejects(b.recordCallCostEvidence({ callId, ...belegt(EL, 5) }), /Reife-Rueckschritt 'beleg_strukturell_unbeschaffbar' -> 'belegt'/);
  assert.deepEqual((await zeilen()).map((zeile) => zeile.reife), [REIFE.STRUKTURELL_UNBESCHAFFBAR]);
});

test("Ein unbekannter Anruf hat keine Belege", async () => {
  const { b } = await zweiInstanzen();
  assert.deepEqual(await speicherBereiche(b).kostenbelege.callCostEvidence("call_gibt_es_nicht"), []);
});

test("Bei gleicher, nicht endgueltiger Reife liest auch die zuerst schreibende Instanz die Werte der anderen", async () => {
  const { a, b, callId } = await zweiInstanzen();
  const vorlaeufig = (betrag) => ({ callId, traeger: EL, reife: REIFE.VORLAEUFIG, betragMikroCents: betrag, waehrung: "EUR" });
  await b.recordCallCostEvidence(vorlaeufig(1));
  await b.drainFlushes();
  await a.recordCallCostEvidence(vorlaeufig(2));
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => zeile.betragMikroCents), [2]);
});

test("Die Belege eines Mandanten stehen unter seinem Mandanten und der Anruf des Nachbarn zeigt nur seine eigenen", async () => {
  const { a, b, callId, fremderCall, zeilen } = await zweiInstanzen();
  await b.leseCall(fremderCall);
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 1) });
  await a.recordCallCostEvidence({ callId: fremderCall, ...belegt(SIP, 2) });
  await a.drainFlushes();
  assert.equal((await zeilen()).length, 2);
  const bereich = speicherBereiche(b).kostenbelege;
  const eigene = await bereich.callCostEvidence(callId);
  const fremde = await bereich.callCostEvidence(fremderCall);
  assert.deepEqual(eigene.map((zeile) => [zeile.tenantId, zeile.betragMikroCents]), [[MANDANT, 1]]);
  assert.deepEqual(fremde.map((zeile) => [zeile.tenantId, zeile.betragMikroCents]), [[ANDERER, 2]]);
});

test("Ein Beleg ohne Betrag kommt auf der anderen Instanz ohne Betrag an", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => [zeile.traeger, zeile.betragMikroCents]), [[SIP, null]]);
});

test("Ein Beleg eines anderen Traegers desselben Anrufs von der anderen Instanz steht neben dem vorhandenen, statt ihn zu ueberschreiben", async () => {
  const { a, b, callId } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await b.drainFlushes();
  await a.recordCallCostEvidence({ callId, ...belegt(EL, 15) });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(
    gelesen.map((zeile) => [zeile.traeger, zeile.reife, zeile.betragMikroCents]).sort(),
    [
      [EL, REIFE.BELEGT, 15],
      [SIP, REIFE.ERWARTET, null],
    ].sort(),
  );
});

test("Ein unveraenderter endgueltiger Beleg schreibt nichts in call_cost_evidence", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await b.drainFlushes();
  const echt = runner.withClient;
  const belegZugriffe = [];
  const zaehlend = (client) => ({
    ...client,
    query: (text, werte) => {
      if (/\b(?:INSERT\s+INTO|UPDATE)\s+call_cost_evidence\b/i.test(text)) belegZugriffe.push(text);
      return client.query(text, werte);
    },
  });
  const zugriffe = mock.method(runner, "withClient", (arbeit) => echt((client) => arbeit(zaehlend(client))));
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await b.drainFlushes();
  zugriffe.mock.restore();
  assert.deepEqual(belegZugriffe, []);
});

test("Ein Beleg gleicher, nicht endgueltiger Reife wird mit den neuen Werten ueberschrieben", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET, versuche: 1 });
  await a.drainFlushes();
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET, versuche: 2, detail: { tier: "zweiter-versuch" } });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => [zeile.reife, zeile.versuche, zeile.detail]), [
    [REIFE.ERWARTET, 2, { tier: "zweiter-versuch" }],
  ]);
});

test("Ein erwarteter Beleg wird zu endgueltig unbeschaffbar hochgestuft und die Datenbank haelt die neue Reife", async () => {
  const { a, callId, zeilen } = await zweiInstanzen({ bKenntAnruf: false });
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET, versuche: 1 });
  await a.drainFlushes();
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR, versuche: 2 });
  await a.drainFlushes();
  assert.deepEqual((await zeilen()).map((zeile) => [zeile.traeger, zeile.reife]), [[SIP, REIFE.STRUKTURELL_UNBESCHAFFBAR]]);
});


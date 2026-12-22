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

test("Das Speichern einer Instanz mit veralteter Kopie loescht keinen Beleg der anderen Instanz", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 500) });
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 500, nachreifbar: true }]);
});

test("Eine Instanz mit veralteter Kopie setzt einen belegten Beleg nicht auf erwartet zurueck", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await b.drainFlushes();
  await a.recordCallCostEvidence({ callId, ...belegt(SIP, 900) });
  await a.drainFlushes();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await b.drainFlushes();
  assert.deepEqual(await zeilen(), [{ call_id: callId, traeger: SIP, reife: REIFE.BELEGT, betrag: 900, nachreifbar: true }]);
});

test("Der Bereich bucht auf der veralteten Instanz keinen Rueckschritt gegen den Beleg der anderen", async () => {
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

test("Eine unbeschaffbare Zeile wird nicht mehr auf belegt gehoben", async () => {
  const { a, b, callId, zeilen } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await a.drainFlushes();
  await b.recordCallCostEvidence({ callId, ...belegt(EL, 5) });
  await b.drainFlushes();
  assert.deepEqual((await zeilen()).map((zeile) => zeile.reife), [REIFE.STRUKTURELL_UNBESCHAFFBAR]);
});

test("Ein unbekannter Anruf hat keine Belege und das Nachladen wirft nicht", async () => {
  const { b } = await zweiInstanzen();
  assert.deepEqual(await speicherBereiche(b).kostenbelege.callCostEvidence("call_gibt_es_nicht"), []);
});

async function mitAusfallDerDatenbank(runner, arbeit) {
  const meldungen = mock.method(console, "error", () => {});
  const datenbank = mock.method(runner, "withClient", () => Promise.reject(new Error("db weg")));
  try {
    await arbeit(meldungen);
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }
}

async function mitAusfallDerBelegtabelle(runner, arbeit) {
  const meldungen = mock.method(console, "error", () => {});
  const echt = runner.withClient;
  const belegtabelleWeg = (client) => ({
    ...client,
    query: (text, werte) => (text.includes("call_cost_evidence") ? Promise.reject(new Error("db weg")) : client.query(text, werte)),
  });
  const datenbank = mock.method(runner, "withClient", (arbeitMitClient) => echt((client) => arbeitMitClient(belegtabelleWeg(client))));
  try {
    await arbeit(meldungen);
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }
}

test("Faellt die Datenbank beim Schreiben aus, steht der Fehler im Log und die Instanz behaelt den Wert", async () => {
  const { b, runner, callId, zeilen } = await zweiInstanzen();
  await mitAusfallDerBelegtabelle(runner, async (meldungen) => {
    const beleg = await b.recordCallCostEvidence({ callId, ...belegt(SIP, 8) });
    await b.drainFlushes();
    const [erste] = meldungen.mock.calls;
    assert.deepEqual(erste.arguments, ["[pg] kostenbelege fehlgeschlagen:", "db weg"]);
    assert.equal(beleg.betragMikroCents, 8);
  });
  assert.deepEqual(await zeilen(), []);
  assert.deepEqual(b.callCostEvidence(callId).map((zeile) => zeile.betragMikroCents), [8]);
});

test("Eine Kopie, die weiter ist als die Datenbank, bleibt beim Nachladen unveraendert", async () => {
  const { a, b, runner, callId } = await zweiInstanzen();
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await a.drainFlushes();
  await mitAusfallDerBelegtabelle(runner, async () => {
    await b.recordCallCostEvidence({ callId, ...belegt(SIP, 60) });
    await b.drainFlushes();
  });
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => [zeile.reife, zeile.betragMikroCents]), [[REIFE.BELEGT, 60]]);
});

test("Gleich weit uebernimmt die Kopie die Werte der anderen Instanz", async () => {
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

test("Faellt die Datenbank beim Nachladen aus, liest die Instanz ihre Kopie weiter und meldet den Fehler", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, ...belegt(SIP, 31) });
  await b.drainFlushes();
  await mitAusfallDerDatenbank(runner, async (meldungen) => {
    const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
    assert.deepEqual(gelesen.map((zeile) => zeile.betragMikroCents), [31]);
    const [erste] = meldungen.mock.calls;
    assert.deepEqual(erste.arguments, ["[pg] kostenbelege fehlgeschlagen:", "db weg"]);
  });
});

test("Ein Beleg ohne Betrag kommt auf der anderen Instanz ohne Betrag an", async () => {
  const { a, b, callId } = await zweiInstanzen({ bKenntAnruf: false });
  await a.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.ERWARTET });
  await a.drainFlushes();
  const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
  assert.deepEqual(gelesen.map((zeile) => [zeile.traeger, zeile.betragMikroCents]), [[SIP, null]]);
});

test("Ein Beleg eines anderen Traegers desselben Anrufs ergaenzt die Kopie, statt den vorhandenen zu ueberschreiben", async () => {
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

test("Ein unveraenderter endgueltiger Beleg loest keinen Datenbankzugriff aus", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await b.drainFlushes();
  const echt = runner.withClient;
  const belegZugriffe = [];
  const zaehlend = (client) => ({
    ...client,
    query: (text, werte) => {
      if (text.includes("call_cost_evidence")) belegZugriffe.push(text);
      return client.query(text, werte);
    },
  });
  const zugriffe = mock.method(runner, "withClient", (arbeit) => echt((client) => arbeit(zaehlend(client))));
  await b.recordCallCostEvidence({ callId, traeger: SIP, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR });
  await b.drainFlushes();
  const anzahl = belegZugriffe.length;
  zugriffe.mock.restore();
  assert.equal(anzahl, 0);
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

test("Faellt die Datenbank beim Nachladen aus, liefert die Instanz fuer einen Anruf, den sie nie geladen hat, eine leere Liste und meldet den Fehler einmal", async () => {
  const { b, runner, callId } = await zweiInstanzen({ bKenntAnruf: false });
  await mitAusfallDerDatenbank(runner, async (meldungen) => {
    const gelesen = await speicherBereiche(b).kostenbelege.callCostEvidence(callId);
    assert.deepEqual(gelesen, []);
    const belegMeldungen = meldungen.mock.calls.filter((aufruf) => aufruf.arguments[0] === "[pg] kostenbelege fehlgeschlagen:");
    assert.deepEqual(belegMeldungen.map((aufruf) => aufruf.arguments), [["[pg] kostenbelege fehlgeschlagen:", "db weg"]]);
  });
});

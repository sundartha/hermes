import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/begriffe/kostenarten.ts";
import { recordElevenLabsKostenBelege } from "../../src/billing/eingang.ts";
import * as fassade from "../../src/store.js";
import { CONVERSATION_DONE_MIT_KOSTEN } from "../fixtures/elevenlabs-conversations.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const KUNDE = "t_kostenbelege_direkt";
const SIP = KOSTENART.TELNYX_SIP;
const EL = KOSTENART.ELEVENLABS_CONVAI;
const EL_BETRAG_AUS_DEM_GESPRAECH = 10_420_301;
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const ZEILEN_SQL = `SELECT call_id, traeger, reife, betrag_mikro_cents::int AS betrag
  FROM call_cost_evidence WHERE call_id = $1 ORDER BY traeger`;
const BELEG_TABELLE = /\bcall_cost_evidence\b/i;
const NACHLADEN = "callCostEvidenceNachladen";

function protokollierenderLaeufer(runner) {
  const protokoll = [];
  const zustand = { halt: null, stoerung: null };
  const mitProtokoll = (client) => ({
    ...client,
    query: (text, werte) => {
      protokoll.push(text);
      if (zustand.stoerung?.test(text)) return Promise.reject(new Error("belegtabelle weg"));
      return client.query(text, werte);
    },
  });
  const laeufer = {
    withClient: (arbeit) => {
      const halt = zustand.halt;
      zustand.halt = null;
      if (!halt) return runner.withClient((client) => arbeit(mitProtokoll(client)));
      halt.erreicht();
      return halt.frei.then(() => runner.withClient((client) => arbeit(mitProtokoll(client))));
    },
  };
  function halteNaechsteVerbindung() {
    const halt = {};
    halt.erreichtVersprechen = new Promise((resolve) => {
      halt.erreicht = resolve;
    });
    halt.frei = new Promise((resolve) => {
      halt.freigeben = resolve;
    });
    zustand.halt = halt;
    return halt;
  }
  const stoere = (muster) => {
    zustand.stoerung = muster;
  };
  return { laeufer, protokoll, halteNaechsteVerbindung, stoere };
}

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  Object.assign(store, fassade.zustandsFunktionen(store));
  await store.init();
  return store;
}

async function anrufAnlegen(store) {
  const { id } = store.createCall({ direction: "outbound", from: "+4930555010001", to: "+4915112340001", tenantId: KUNDE });
  await store.persistCall(id);
  await store.drainFlushes();
  return id;
}

async function zweiInstanzen() {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  const a = protokollierenderLaeufer(runner);
  const storeA = await oeffneSpeicher(a.laeufer);
  await storeA.ensureTenant(KUNDE);
  const storeB = await oeffneSpeicher(runner);
  const zeilen = async (callId) => {
    await db.query(MANDANT_SETZEN, [KUNDE]);
    return (await db.query(ZEILEN_SQL, [callId])).rows;
  };
  return { db, runner, a: { ...a, store: storeA }, storeB, zeilen };
}

const belegt = (callId, traeger, betrag) => ({ callId, traeger, reife: REIFE.BELEGT, betragMikroCents: betrag, waehrung: "EUR", quelle: "test" });
const vorlaeufig = (callId, traeger, betrag) => ({ callId, traeger, reife: REIFE.VORLAEUFIG, betragMikroCents: betrag, waehrung: "EUR", quelle: "test" });
const kurz = (belege) => belege.map((beleg) => [beleg.callId, beleg.traeger, beleg.reife, beleg.betragMikroCents]);

function vorDerFreigabe(t, arbeit, was) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error(`${was}: nicht fertig, solange das Speichern haengt`));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(arbeit)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("Zwei Instanzen schreiben gleichzeitig Kostenbelege zu verschiedenen Anrufen: jede liest ohne Neustart je Anruf genau den einen Beleg", GRENZE, async () => {
  const { a, storeB } = await zweiInstanzen();
  const anrufA = await anrufAnlegen(a.store);
  const anrufB = await anrufAnlegen(storeB);

  await Promise.all([
    a.store.recordCallCostEvidence(belegt(anrufA, SIP, 111)),
    storeB.recordCallCostEvidence(belegt(anrufB, SIP, 222)),
  ]);

  for (const [name, store] of [["A", a.store], ["B", storeB]]) {
    assert.deepEqual(kurz(await store.callCostEvidence(anrufA)), [[anrufA, SIP, REIFE.BELEGT, 111]], `Instanz ${name} liest den Beleg zu Anruf A`);
    assert.deepEqual(kurz(await store.callCostEvidence(anrufB)), [[anrufB, SIP, REIFE.BELEGT, 222]], `Instanz ${name} liest den Beleg zu Anruf B`);
  }
});

test("Zwei Instanzen schreiben gleichzeitig denselben Traeger desselben Anrufs: es entsteht genau eine Zeile", GRENZE, async () => {
  const { a, storeB, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);

  await Promise.all([
    a.store.recordCallCostEvidence(vorlaeufig(anruf, EL, 40)),
    storeB.recordCallCostEvidence(vorlaeufig(anruf, EL, 40)),
  ]);

  assert.deepEqual(await zeilen(anruf), [{ call_id: anruf, traeger: EL, reife: REIFE.VORLAEUFIG, betrag: 40 }]);
});

test("Die Belege eines Anrufs kommen auf jeder Instanz nach Traeger sortiert, egal in welcher Reihenfolge sie geschrieben wurden", GRENZE, async () => {
  const { a, storeB } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  await a.store.recordCallCostEvidence({ callId: anruf, traeger: SIP, reife: REIFE.ERWARTET });
  await storeB.recordCallCostEvidence(vorlaeufig(anruf, EL, 9));

  for (const [name, store] of [["A", a.store], ["B", storeB]]) {
    assert.deepEqual(
      (await store.callCostEvidence(anruf)).map((beleg) => [beleg.traeger, beleg.reife]),
      [
        [EL, REIFE.VORLAEUFIG],
        [SIP, REIFE.ERWARTET],
      ],
      `Instanz ${name}`,
    );
  }
});

test("Kommt das Ergebnis eines ElevenLabs-Gespraechs zweimal, auf zwei Instanzen, steht je Traeger genau eine Zeile in call_cost_evidence", GRENZE, async () => {
  const { a, storeB, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  const nachlauf = (store) =>
    recordElevenLabsKostenBelege({
      store,
      callId: anruf,
      conversation: CONVERSATION_DONE_MIT_KOSTEN,
      belegNachreifbar: true,
      erwarteTelnyxSip: true,
      jetzt: () => new Date("2026-06-01T10:00:00.000Z"),
    });

  await nachlauf(a.store);
  await nachlauf(storeB);

  assert.deepEqual(await zeilen(anruf), [
    { call_id: anruf, traeger: EL, reife: REIFE.VORLAEUFIG, betrag: EL_BETRAG_AUS_DEM_GESPRAECH },
    { call_id: anruf, traeger: SIP, reife: REIFE.ERWARTET, betrag: null },
  ]);
});

test("Ein zweiter Beleg mit derselben endgueltigen Reife auf der anderen Instanz aendert die Zeile nicht und liefert den vorhandenen Beleg", GRENZE, async () => {
  const { a, storeB, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  const unbeschaffbar = (betrag) => ({ callId: anruf, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR, betragMikroCents: betrag, waehrung: "EUR" });

  const erster = await a.store.recordCallCostEvidence(unbeschaffbar(11));
  const zweiter = await storeB.recordCallCostEvidence(unbeschaffbar(99));

  assert.deepEqual(await zeilen(anruf), [{ call_id: anruf, traeger: EL, reife: REIFE.STRUKTURELL_UNBESCHAFFBAR, betrag: 11 }]);
  assert.deepEqual(
    [zweiter.id, zweiter.betragMikroCents],
    [erster.id, 11],
    "Instanz B gibt den Beleg zurueck, der in der Datenbank steht, nicht ihre eigene Eingabe",
  );
});

test("Ein Reife-Rueckschritt wird auch ueber zwei Instanzen abgelehnt: A vorlaeufig, B belegt, A wieder vorlaeufig wirft, die Zeile bleibt belegt", GRENZE, async () => {
  const { a, storeB, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);

  await a.store.recordCallCostEvidence(vorlaeufig(anruf, EL, 5));
  await storeB.recordCallCostEvidence(belegt(anruf, EL, 70));
  await assert.rejects(
    a.store.recordCallCostEvidence(vorlaeufig(anruf, EL, 6)),
    (fehler) => {
      assert.match(fehler.message, /recordCallCostEvidence: Reife-Rueckschritt 'belegt' -> 'vorlaeufig'/);
      assert.ok(fehler.message.includes(`call=${anruf}`), fehler.message);
      assert.ok(fehler.message.includes(`traeger=${EL}`), fehler.message);
      return true;
    },
  );

  assert.deepEqual(await zeilen(anruf), [{ call_id: anruf, traeger: EL, reife: REIFE.BELEGT, betrag: 70 }]);
});

test("Haengt das Speichern, werden Kostenbelege trotzdem geschrieben und auf beiden Instanzen gelesen", GRENZE, async (t) => {
  const { a, storeB, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  const halt = a.halteNaechsteVerbindung();
  const gespeichert = a.store.save();
  await halt.erreichtVersprechen;
  t.after(async () => {
    halt.freigeben();
    await gespeichert;
  });

  const beleg = await vorDerFreigabe(t, a.store.recordCallCostEvidence(belegt(anruf, SIP, 321)), "recordCallCostEvidence");
  assert.equal(beleg.betragMikroCents, 321);
  assert.deepEqual(await zeilen(anruf), [{ call_id: anruf, traeger: SIP, reife: REIFE.BELEGT, betrag: 321 }], "der Beleg steht in der Datenbank");
  assert.deepEqual(kurz(await vorDerFreigabe(t, a.store.callCostEvidence(anruf), "callCostEvidence auf A")), [[anruf, SIP, REIFE.BELEGT, 321]]);
  assert.deepEqual(kurz(await vorDerFreigabe(t, storeB.callCostEvidence(anruf), "callCostEvidence auf B")), [[anruf, SIP, REIFE.BELEGT, 321]]);
});

test("Scheitert das Schreiben eines Belegs in der Datenbank, bekommt der Aufrufer den Fehler und es steht kein Beleg da", GRENZE, async () => {
  const { a, zeilen } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  const meldungen = mock.method(console, "error", () => {});
  a.stoere(BELEG_TABELLE);
  try {
    await assert.rejects(a.store.recordCallCostEvidence(belegt(anruf, SIP, 8)), /belegtabelle weg/);
  } finally {
    a.stoere(null);
    meldungen.mock.restore();
  }
  assert.deepEqual(await zeilen(anruf), []);
  assert.deepEqual(await a.store.callCostEvidence(anruf), [], "auch die schreibende Instanz zeigt keinen Beleg, den es nicht gibt");
});

test("Scheitert das Lesen der Belege in der Datenbank, bekommt der Aufrufer den Fehler statt einer leeren Liste", GRENZE, async () => {
  const { a, storeB } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  await storeB.recordCallCostEvidence(belegt(anruf, SIP, 12));
  const meldungen = mock.method(console, "error", () => {});
  a.stoere(BELEG_TABELLE);
  try {
    await assert.rejects(Promise.resolve().then(() => a.store.callCostEvidence(anruf)), /belegtabelle weg/);
  } finally {
    a.stoere(null);
    meldungen.mock.restore();
  }
});

test("Der Start und das Nachladen eines Kunden lesen keine Kostenbelege, und der Speicher haelt keine Kopie davon", GRENZE, async () => {
  const { db, runner, a, storeB } = await zweiInstanzen();
  const anruf = await anrufAnlegen(a.store);
  await storeB.recordCallCostEvidence(belegt(anruf, SIP, 5));

  const neu = protokollierenderLaeufer(runner);
  const store = makePgStore(neu.laeufer);
  await store.init();
  assert.deepEqual(neu.protokoll.filter((text) => BELEG_TABELLE.test(text)), [], "init() fragt call_cost_evidence ab");
  assert.equal("callCostEvidence" in store.load(), false, "nach init() liegt eine Kopie der Kostenbelege im Speicher");

  const weiterer = "t_kostenbelege_spaeter";
  await db.query(MANDANT_SETZEN, [weiterer]);
  await db.query(KUNDE_ANLEGEN, [weiterer]);
  neu.protokoll.length = 0;
  assert.equal(await store.ensureTenant(weiterer), true, "der neue Kunde wird gefunden");
  assert.deepEqual(neu.protokoll.filter((text) => BELEG_TABELLE.test(text)), [], "ensureTenant fragt call_cost_evidence ab");
});

test("Speicher und Fassade bieten kein Nachladen der Kostenbelege mehr an, weil es keine Kopie mehr gibt", GRENZE, async () => {
  const { a } = await zweiInstanzen();
  assert.equal(NACHLADEN in fassade, false, "Fassade src/store.js");
  assert.equal(NACHLADEN in a.store, false, "pg-Speicher");
});

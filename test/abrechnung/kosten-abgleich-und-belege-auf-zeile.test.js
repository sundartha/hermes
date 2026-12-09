import assert from "node:assert/strict";
import { test } from "node:test";

import { COST_TRUING_SOURCE, REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/billing/kostenarten.ts";
import { makePostgresBudgetReserve, speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_6759_kosten_kunde";
const BETRAG_MIKRO_CENT = 4321;
const IST_KOSTEN_MIKRO_CENT = 98765;
const ABGLEICH_GESCHLOSSEN = "2026-12-09T08:00:00.000Z";
const SPAETER_GESCHLOSSEN = "2026-12-09T09:00:00.000Z";
const NEUE_IST_KOSTEN_MIKRO_CENT = 12345;
const DECKE_CENT = 10000;
const RESERVE_CENT = 30;
const ANDERE_RESERVE_CENT = 45;
const RESERVE_ABLAUF_S = 600;
const RESERVE_ZEILEN_SQL = "SELECT call_id, cents::int AS cents FROM budget_reservierung WHERE tenant_id = $1 ORDER BY cents";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const BELEGE_SQL = `SELECT tenant_id, call_id, traeger, reife, betrag_mikro_cents::int AS betrag
  FROM call_cost_evidence WHERE call_id = $1 ORDER BY traeger`;
const ABGLEICH_SQL = `SELECT cost_trued_at, cost_trued_source, cost_truing_attempts::int AS versuche,
  actual_cost_micro_cents::int AS ist_kosten FROM call WHERE id = $1`;

async function mitAnruf() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  const call = a.createCall({ direction: "outbound", from: "+4930555016759", to: "+4915112356759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  const neueInstanz = async () => {
    const instanz = makePgStore(runner);
    await instanz.init();
    return instanz;
  };
  const mitProtokoll = async (protokoll) => {
    const protokollierend = {
      withClient: (arbeit) =>
        runner.withClient((client) =>
          arbeit({
            ...client,
            query: (text, werte) => {
              protokoll.push(text);
              return client.query(text, werte);
            },
          }),
        ),
    };
    const instanz = makePgStore(protokollierend);
    await instanz.init();
    return instanz;
  };
  const mitTor = async (muster) => {
    let oeffnen;
    let erreicht;
    const offen = new Promise((weiter) => {
      oeffnen = weiter;
    });
    const angekommen = new Promise((melden) => {
      erreicht = melden;
    });
    const torLaeufer = {
      withClient: (arbeit) =>
        runner.withClient((client) =>
          arbeit({
            ...client,
            query: async (text, werte) => {
              if (muster.test(text)) {
                erreicht();
                await offen;
              }
              return client.query(text, werte);
            },
          }),
        ),
    };
    const instanz = makePgStore(torLaeufer);
    await instanz.init();
    return { instanz, angekommen, oeffnen };
  };
  return { a, db, runner, callId: call.id, neueInstanz, mitProtokoll, mitTor };
}

const BELEG_SCHREIBEN = /INSERT\s+INTO\s+call_cost_evidence/i;
const ANRUF_AENDERN = /^\s*UPDATE\s+call\b/i;
const RESERVE_ZUGRIFF = /budget_reservierung/i;

function beobachte(versprechen) {
  const stand = { fertig: false, wert: undefined };
  stand.ende = Promise.resolve(versprechen).then((wert) => {
    stand.fertig = true;
    stand.wert = wert;
    return wert;
  });
  return stand;
}

const nachDenWartendenSchritten = () => new Promise((weiter) => setImmediate(weiter));

const beleg = (callId) => ({
  callId,
  traeger: KOSTENART.TELNYX_SIP,
  reife: REIFE.BELEGT,
  betragMikroCents: BETRAG_MIKRO_CENT,
  waehrung: "EUR",
  quelle: "test",
});

const anrufUpdates = (protokoll) => protokoll.filter((text) => /^\s*UPDATE\s+call\b/i.test(text));

async function reserviere(runner, callId, cents) {
  const reserve = await makePostgresBudgetReserve(runner);
  const angelegt = await reserve.reservieren({ callId, tenantId: MANDANT, cents, capCents: DECKE_CENT, ablaufS: RESERVE_ABLAUF_S, cfg: {} });
  assert.deepEqual(angelegt, { reserviert: true });
}

async function abfrage(db, sql, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return (await db.query(sql, [callId])).rows;
}

async function fehlerVon(schreiben) {
  try {
    await schreiben();
    return null;
  } catch (fehler) {
    return fehler;
  }
}

test("6759 K9: eine Instanz, die den Anruf nicht angelegt und nie gelesen hat, bucht einen Kostenbeleg, und er steht danach in call_cost_evidence", async () => {
  const { db, callId, neueInstanz } = await mitAnruf();
  const b = await neueInstanz();

  const fehler = await fehlerVon(() =>
    speicherBereiche(b).kostenbelege.recordCallCostEvidence({
      callId,
      traeger: KOSTENART.TELNYX_SIP,
      reife: REIFE.BELEGT,
      betragMikroCents: BETRAG_MIKRO_CENT,
      waehrung: "EUR",
      quelle: "test",
    }),
  );
  await b.drainFlushes();

  assert.equal(fehler?.message, undefined, "das Buchen des Belegs zum Anruf einer anderen Instanz wirft nicht");

  assert.deepEqual(
    await abfrage(db, BELEGE_SQL, callId),
    [{ tenant_id: MANDANT, call_id: callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.BELEGT, betrag: BETRAG_MIKRO_CENT }],
    "der Beleg zum Anruf einer anderen Instanz steht unter dem Mandanten des Anrufs in call_cost_evidence",
  );
});

test("6759 K9: ein wiedergeoeffneter Kostenabgleich steht nach einem Neustart weiter leer in der Datenbank", async () => {
  const { a, db, callId, neueInstanz } = await mitAnruf();
  await a.schliesseKostenAbgleich(callId, {
    closedAt: ABGLEICH_GESCHLOSSEN,
    source: COST_TRUING_SOURCE.DETAIL_RECORDS,
    actualCostMicroCents: IST_KOSTEN_MIKRO_CENT,
  });
  await a.drainFlushes();
  assert.equal((await abfrage(db, ABGLEICH_SQL, callId))[0].cost_trued_at, ABGLEICH_GESCHLOSSEN);

  await a.oeffneKostenAbgleichErneut(callId);
  await a.drainFlushes();
  const nachNeustart = await neueInstanz();

  assert.equal(
    (await abfrage(db, ABGLEICH_SQL, callId))[0].cost_trued_at,
    null,
    "der wiedergeoeffnete Kostenabgleich ist in der Datenbank leer",
  );
  assert.equal((await nachNeustart.leseCall(callId)).costTruedAt, null, "nach dem Neustart liest die Instanz den Abgleich als offen");
});

test("6759 K1: B hat den Anruf vorher gelesen, A oeffnet den Kostenabgleich erneut, und das Speichern von B schliesst ihn nicht wieder", async () => {
  const { a, db, callId, neueInstanz } = await mitAnruf();
  await a.schliesseKostenAbgleich(callId, { closedAt: ABGLEICH_GESCHLOSSEN, source: COST_TRUING_SOURCE.DETAIL_RECORDS });
  await a.drainFlushes();
  const b = await neueInstanz();
  await b.attachActiveCall(callId);

  await a.oeffneKostenAbgleichErneut(callId);
  await a.drainFlushes();
  await b.save();
  await b.drainFlushes();

  assert.equal(
    (await abfrage(db, ABGLEICH_SQL, callId))[0].cost_trued_at,
    null,
    "das Speichern der alten Kopie von B setzt den wiedergeoeffneten Abgleich von A nicht zurueck",
  );
});

test("6759 K1: B hat den Anruf vorher gelesen, A vermerkt einen Abgleich-Versuch, und das Speichern von B setzt ihn nicht zurueck", async () => {
  const { a, db, callId, neueInstanz } = await mitAnruf();
  const b = await neueInstanz();
  await b.attachActiveCall(callId);

  await a.recordCallCostTruingResult(callId, { source: COST_TRUING_SOURCE.INCOMPLETE, actualCostMicroCents: IST_KOSTEN_MIKRO_CENT, closedAt: null });
  await a.drainFlushes();
  await b.save();
  await b.drainFlushes();

  assert.deepEqual(
    await abfrage(db, ABGLEICH_SQL, callId),
    [{ cost_trued_at: null, cost_trued_source: COST_TRUING_SOURCE.INCOMPLETE, versuche: 1, ist_kosten: IST_KOSTEN_MIKRO_CENT }],
    "das Speichern der alten Kopie von B ueberschreibt den Abgleich-Versuch von A nicht",
  );
});

test("6759 K9: schliesseKostenAbgleich auf einer Instanz ohne Kopie schreibt alle vier Abgleich-Spalten einzeln auf die Zeile", async () => {
  const { a, db, callId, neueInstanz } = await mitAnruf();
  await a.recordCallCostTruingResult(callId, { source: COST_TRUING_SOURCE.INCOMPLETE, actualCostMicroCents: IST_KOSTEN_MIKRO_CENT, closedAt: null });
  await a.drainFlushes();
  const b = await neueInstanz();

  await b.schliesseKostenAbgleich(callId, {
    closedAt: ABGLEICH_GESCHLOSSEN,
    source: COST_TRUING_SOURCE.DETAIL_RECORDS,
    actualCostMicroCents: NEUE_IST_KOSTEN_MIKRO_CENT,
  });

  const [zeile] = await abfrage(db, ABGLEICH_SQL, callId);
  assert.strictEqual(zeile.cost_trued_at, ABGLEICH_GESCHLOSSEN, "cost_trued_at traegt den Abschlusszeitpunkt");
  assert.strictEqual(zeile.cost_trued_source, COST_TRUING_SOURCE.DETAIL_RECORDS, "cost_trued_source traegt die Herkunft des Abschlusses");
  assert.strictEqual(zeile.ist_kosten, NEUE_IST_KOSTEN_MIKRO_CENT, "actual_cost_micro_cents traegt die gemessenen Ist-Kosten des Abschlusses");
  assert.strictEqual(zeile.versuche, 1, "cost_truing_attempts behaelt den einen vermerkten Versuch");
});

test("6759 K9: schliesseKostenAbgleich auf einem schon geschlossenen Abgleich setzt kein UPDATE call ab und laesst die Zeile unveraendert", async () => {
  const { a, db, callId, mitProtokoll } = await mitAnruf();
  await a.schliesseKostenAbgleich(callId, { closedAt: ABGLEICH_GESCHLOSSEN, source: COST_TRUING_SOURCE.DETAIL_RECORDS, actualCostMicroCents: IST_KOSTEN_MIKRO_CENT });
  await a.drainFlushes();
  const protokoll = [];
  const b = await mitProtokoll(protokoll);

  await b.schliesseKostenAbgleich(callId, { closedAt: SPAETER_GESCHLOSSEN, source: COST_TRUING_SOURCE.INCOMPLETE, actualCostMicroCents: NEUE_IST_KOSTEN_MIKRO_CENT });
  await b.drainFlushes();

  assert.deepEqual(anrufUpdates(protokoll), [], "ein schon geschlossener Abgleich wird nicht erneut auf die Zeile geschrieben");
  assert.deepEqual(
    await abfrage(db, ABGLEICH_SQL, callId),
    [{ cost_trued_at: ABGLEICH_GESCHLOSSEN, cost_trued_source: COST_TRUING_SOURCE.DETAIL_RECORDS, versuche: 0, ist_kosten: IST_KOSTEN_MIKRO_CENT }],
    "der erste Abschluss bleibt auf der Zeile stehen",
  );
});

test("6759 K9: oeffneKostenAbgleichErneut auf einem offenen Abgleich setzt kein UPDATE call ab", async () => {
  const { callId, mitProtokoll } = await mitAnruf();
  const protokoll = [];
  const b = await mitProtokoll(protokoll);

  await b.oeffneKostenAbgleichErneut(callId);
  await b.drainFlushes();

  assert.deepEqual(anrufUpdates(protokoll), [], "ein offener Abgleich wird nicht erneut auf die Zeile geschrieben");
});

test("6759 K9: die Instanz, in deren Kopie der Anruf steht, bucht einen Kostenbeleg, und er steht in call_cost_evidence, sobald das Buchen fertig ist", async () => {
  const { a, db, callId } = await mitAnruf();

  await speicherBereiche(a).kostenbelege.recordCallCostEvidence(beleg(callId));

  assert.deepEqual(
    await abfrage(db, BELEGE_SQL, callId),
    [{ tenant_id: MANDANT, call_id: callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.BELEGT, betrag: BETRAG_MIKRO_CENT }],
    "das Buchen des Belegs zu einem Anruf in der Kopie wartet, bis die Belegzeile in call_cost_evidence steht",
  );
});

test("6759 K9: eine Instanz ohne Kopie bucht einen Kostenbeleg, und er steht in call_cost_evidence, sobald das Buchen fertig ist", async () => {
  const { db, callId, neueInstanz } = await mitAnruf();
  const b = await neueInstanz();

  await speicherBereiche(b).kostenbelege.recordCallCostEvidence(beleg(callId));

  assert.equal((await abfrage(db, BELEGE_SQL, callId)).length, 1, "das Buchen wartet, bis die Belegzeile in call_cost_evidence steht");
});

test("6759 K6: ein Kostenbeleg zu einem Anruf ohne Zeile lehnt beim Aufrufer ab und schreibt keine Belegzeile", async () => {
  const { db, neueInstanz } = await mitAnruf();
  const b = await neueInstanz();
  const unbekannt = "call_6759_ohne_zeile";

  const fehler = await fehlerVon(() => speicherBereiche(b).kostenbelege.recordCallCostEvidence(beleg(unbekannt)));
  await b.drainFlushes();

  assert.ok(fehler instanceof Error, "das Buchen zu einem Anruf ohne Zeile lehnt beim Aufrufer ab");
  assert.deepEqual(await abfrage(db, BELEGE_SQL, unbekannt), [], "zu einem Anruf ohne Zeile entsteht keine Belegzeile");
});

test("6759 K8: eine Instanz gibt die Reserve eines aus der Datenbank gelesenen Anrufs frei, eine zweite Freigabe gibt nichts frei, die Reserve eines anderen Anrufs bleibt", async () => {
  const { a, db, runner, callId, neueInstanz } = await mitAnruf();
  const anderer = a.createCall({ direction: "outbound", from: "+4930555016759", to: "+4915112356760", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await a.persistCall(anderer.id);
  await a.drainFlushes();
  await reserviere(runner, callId, RESERVE_CENT);
  await reserviere(runner, anderer.id, ANDERE_RESERVE_CENT);
  const b = await neueInstanz();
  const gelesen = await b.leseCall(callId);

  const erste = await b.releaseOutboundReserve(gelesen);
  const zweite = await b.releaseOutboundReserve(gelesen);

  assert.equal(erste, true, "die Reserve des gelesenen Anrufs wird freigegeben");
  assert.equal(zweite, false, "die zweite Freigabe desselben Anrufs gibt nichts mehr frei");
  assert.deepEqual(
    await abfrage(db, RESERVE_ZEILEN_SQL, MANDANT),
    [{ call_id: anderer.id, cents: ANDERE_RESERVE_CENT }],
    "budget_reservierung fuehrt keine Zeile mehr zum beendeten Anruf, die Reserve des anderen Anrufs bleibt",
  );
});

test("6759 K8: releaseOutboundReserve ohne Anruf, ohne Kennung oder ohne Mandant gibt nichts frei, wirft nicht und fragt budget_reservierung nicht ab", async () => {
  const { a, db, runner, callId, mitProtokoll } = await mitAnruf();
  await reserviere(runner, callId, RESERVE_CENT);
  const protokoll = [];
  const b = await mitProtokoll(protokoll);
  const gelesen = await a.leseCall(callId);

  const ohneAnruf = await fehlerVon(async () => assert.equal(await b.releaseOutboundReserve(undefined), false, "ohne Anruf wird nichts freigegeben"));
  const ohneKennung = await fehlerVon(async () =>
    assert.equal(await b.releaseOutboundReserve({ tenantId: MANDANT, reserveCents: RESERVE_CENT }), false, "ohne Anrufkennung wird nichts freigegeben"),
  );
  const ohneMandant = await fehlerVon(async () =>
    assert.equal(await b.releaseOutboundReserve({ id: gelesen.id, reserveCents: RESERVE_CENT }), false, "ohne Mandant wird nichts freigegeben"),
  );

  assert.equal(ohneAnruf, null, "die Freigabe ohne Anruf wirft nicht");
  assert.equal(ohneKennung, null, "die Freigabe ohne Anrufkennung wirft nicht");
  assert.equal(ohneMandant, null, "die Freigabe ohne Mandant wirft nicht");
  assert.deepEqual(protokoll.filter((text) => RESERVE_ZUGRIFF.test(text)), [], "ohne Kennung oder Mandant geht keine Abfrage an budget_reservierung");
  assert.deepEqual(await abfrage(db, RESERVE_ZEILEN_SQL, MANDANT), [{ call_id: callId, cents: RESERVE_CENT }], "die Reserve des Anrufs bleibt stehen");
});

test("6759 K8: nach der Freigabe traegt der uebergebene Anruf die Marke reserveReleased", async () => {
  const { db, runner, callId, neueInstanz } = await mitAnruf();
  await reserviere(runner, callId, RESERVE_CENT);
  const b = await neueInstanz();
  const gelesen = await b.leseCall(callId);

  assert.equal(await b.releaseOutboundReserve(gelesen), true);

  assert.equal(gelesen.reserveReleased, true, "der freigegebene Anruf ist als freigegeben markiert, wie im JSON-Speicher");
  assert.deepEqual(await abfrage(db, RESERVE_ZEILEN_SQL, MANDANT), [], "die Reservierungszeile ist weg");
});

test("6759 K9 (9a): die Instanz mit dem Anruf in der Kopie bucht den Beleg sofort in die Kopie, das Buchen ist aber erst fertig, wenn die Belegzeile geschrieben ist", async () => {
  const { db, callId, mitTor } = await mitAnruf();
  const { instanz: kopie, angekommen, oeffnen } = await mitTor(BELEG_SCHREIBEN);
  await kopie.attachActiveCall(callId);

  const buchen = beobachte(kopie.recordCallCostEvidence(beleg(callId)));
  const sofort = kopie.callCostEvidence(callId).map((zeile) => [zeile.traeger, zeile.reife, zeile.betragMikroCents]);
  await angekommen;
  await nachDenWartendenSchritten();

  assert.deepEqual(sofort, [[KOSTENART.TELNYX_SIP, REIFE.BELEGT, BETRAG_MIKRO_CENT]], "der Beleg steht ohne Warten in der Kopie");
  assert.equal(buchen.fertig, false, "solange die Belegzeile nicht geschrieben ist, ist das Buchen nicht fertig");

  oeffnen();
  const gebucht = await buchen.ende;
  assert.deepEqual(
    [gebucht.callId, gebucht.traeger, gebucht.reife, gebucht.betragMikroCents, gebucht.tenantId],
    [callId, KOSTENART.TELNYX_SIP, REIFE.BELEGT, BETRAG_MIKRO_CENT, MANDANT],
    "das Buchen liefert den gebuchten Beleg",
  );
  assert.equal((await abfrage(db, BELEGE_SQL, callId)).length, 1, "danach steht die Belegzeile in call_cost_evidence");
});

test("6759 K9 (9b): eine Instanz ohne Kopie ist mit dem Buchen erst fertig, wenn die Belegzeile geschrieben ist, und liefert den gebuchten Beleg", async () => {
  const { db, callId, mitTor } = await mitAnruf();
  const { instanz: b, angekommen, oeffnen } = await mitTor(BELEG_SCHREIBEN);

  const buchen = beobachte(b.recordCallCostEvidence(beleg(callId)));
  await angekommen;
  await nachDenWartendenSchritten();

  assert.equal(buchen.fertig, false, "solange die Belegzeile nicht geschrieben ist, ist das Buchen nicht fertig");
  assert.deepEqual(await abfrage(db, BELEGE_SQL, callId), [], "vor dem Schreiben steht noch keine Belegzeile");

  oeffnen();
  const gebucht = await buchen.ende;
  assert.deepEqual(
    [gebucht.callId, gebucht.traeger, gebucht.reife, gebucht.betragMikroCents, gebucht.tenantId],
    [callId, KOSTENART.TELNYX_SIP, REIFE.BELEGT, BETRAG_MIKRO_CENT, MANDANT],
    "das Buchen liefert den gebuchten Beleg mit dem Mandanten der Anrufzeile",
  );
  assert.deepEqual(
    await abfrage(db, BELEGE_SQL, callId),
    [{ tenant_id: MANDANT, call_id: callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.BELEGT, betrag: BETRAG_MIKRO_CENT }],
    "sobald das Buchen fertig ist, steht die Belegzeile in call_cost_evidence",
  );
});

test("6759 K9 (9c): Schliessen und Wiederoeffnen des Kostenabgleichs sind erst fertig, wenn die Zeile geschrieben ist", async () => {
  const { db, callId, mitTor } = await mitAnruf();
  const schliessenTor = await mitTor(ANRUF_AENDERN);

  const schliessen = beobachte(
    schliessenTor.instanz.schliesseKostenAbgleich(callId, { closedAt: ABGLEICH_GESCHLOSSEN, source: COST_TRUING_SOURCE.DETAIL_RECORDS, actualCostMicroCents: IST_KOSTEN_MIKRO_CENT }),
  );
  await schliessenTor.angekommen;
  await nachDenWartendenSchritten();
  assert.equal(schliessen.fertig, false, "solange die Zeile nicht geschrieben ist, ist das Schliessen nicht fertig");
  schliessenTor.oeffnen();
  await schliessen.ende;
  assert.equal((await abfrage(db, ABGLEICH_SQL, callId))[0].cost_trued_at, ABGLEICH_GESCHLOSSEN, "sobald das Schliessen fertig ist, steht der Abschluss auf der Zeile");

  const oeffnenTor = await mitTor(ANRUF_AENDERN);
  const wiederoeffnen = beobachte(oeffnenTor.instanz.oeffneKostenAbgleichErneut(callId));
  await oeffnenTor.angekommen;
  await nachDenWartendenSchritten();
  assert.equal(wiederoeffnen.fertig, false, "solange die Zeile nicht geschrieben ist, ist das Wiederoeffnen nicht fertig");
  oeffnenTor.oeffnen();
  await wiederoeffnen.ende;
  assert.equal((await abfrage(db, ABGLEICH_SQL, callId))[0].cost_trued_at, null, "sobald das Wiederoeffnen fertig ist, ist der Abgleich auf der Zeile leer");
});

test("6759 K6: ein Kostenbeleg ohne Anrufkennung lehnt auf einer Instanz ohne Kopie wie zu einem unbekannten Anruf ab und hinterlaesst keinen Beleg", async () => {
  const { neueInstanz } = await mitAnruf();
  const b = await neueInstanz();

  const fehler = await fehlerVon(() => speicherBereiche(b).kostenbelege.recordCallCostEvidence(beleg(undefined)));
  await b.drainFlushes();

  assert.match(String(fehler?.message), /nicht gefunden/, "das Buchen ohne Anrufkennung lehnt ab, weil es keinen Anruf dazu gibt");
  assert.deepEqual(b.callCostEvidence(undefined), [], "ohne Anrufkennung entsteht auch in der Kopie kein Beleg");
});

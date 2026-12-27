import assert from "node:assert/strict";
import { test } from "node:test";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/begriffe/kostenarten.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { leseKostenbelege } from "../gemeinsam/pglite-bestand.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_6759_kosten_kunde";
const BETRAG_MIKRO_CENT = 4321;
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const BELEGE_SQL = `SELECT tenant_id, call_id, traeger, reife, betrag_mikro_cents::int AS betrag
  FROM call_cost_evidence WHERE call_id = $1 ORDER BY traeger`;

async function mitAnruf() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  const call = a.createCall({ direction: "outbound", from: "+4930555016759", to: "+4915112356759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await a.persistCall(call.id);
  const neueInstanz = async () => {
    const instanz = makePgStore(runner);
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
  return { a, db, runner, callId: call.id, neueInstanz, mitTor };
}

const BELEG_SCHREIBEN = /INSERT\s+INTO\s+call_cost_evidence/i;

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

  assert.equal(fehler?.message, undefined, "das Buchen des Belegs zum Anruf einer anderen Instanz wirft nicht");

  assert.deepEqual(
    await abfrage(db, BELEGE_SQL, callId),
    [{ tenant_id: MANDANT, call_id: callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.BELEGT, betrag: BETRAG_MIKRO_CENT }],
    "der Beleg zum Anruf einer anderen Instanz steht unter dem Mandanten des Anrufs in call_cost_evidence",
  );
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
  await b.schreibvorgaengeAbwarten();

  assert.ok(fehler instanceof Error, "das Buchen zu einem Anruf ohne Zeile lehnt beim Aufrufer ab");
  assert.deepEqual(await abfrage(db, BELEGE_SQL, unbekannt), [], "zu einem Anruf ohne Zeile entsteht keine Belegzeile");
});

test("6759 K9 (9a): die Instanz, die den Anruf angehaengt hat, ist mit dem Buchen erst fertig, wenn die Belegzeile geschrieben ist", async () => {
  const { db, callId, mitTor } = await mitAnruf();
  const { instanz: kopie, angekommen, oeffnen } = await mitTor(BELEG_SCHREIBEN);
  await kopie.attachActiveCall(callId);

  const buchen = beobachte(kopie.recordCallCostEvidence(beleg(callId)));
  await angekommen;
  await nachDenWartendenSchritten();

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

test("6759 K6: ein Kostenbeleg ohne Anrufkennung lehnt auf einer Instanz ohne Kopie wie zu einem unbekannten Anruf ab und hinterlaesst keinen Beleg", async () => {
  const { db, neueInstanz } = await mitAnruf();
  const b = await neueInstanz();

  const fehler = await fehlerVon(() => speicherBereiche(b).kostenbelege.recordCallCostEvidence(beleg(undefined)));
  await b.schreibvorgaengeAbwarten();

  assert.match(String(fehler?.message), /nicht gefunden/, "das Buchen ohne Anrufkennung lehnt ab, weil es keinen Anruf dazu gibt");
  assert.deepEqual(await leseKostenbelege(db), [], "ohne Anrufkennung entsteht kein Beleg");
});

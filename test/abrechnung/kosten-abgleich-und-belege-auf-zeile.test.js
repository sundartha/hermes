import assert from "node:assert/strict";
import { test } from "node:test";

import { COST_TRUING_SOURCE, REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/billing/kostenarten.ts";
import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_6759_kosten_kunde";
const BETRAG_MIKRO_CENT = 4321;
const IST_KOSTEN_MIKRO_CENT = 98765;
const ABGLEICH_GESCHLOSSEN = "2026-12-09T08:00:00.000Z";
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
  return { a, db, callId: call.id, neueInstanz };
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

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore, pflichtSchreibwegeVon } from "../pg-helpers.js";

const MANDANT = "tenant_anruf_kosten_flush";
const KOSTEN_CENT = 100;
const ZWEITER_ANRUF_CENT = 20;
const EIGEN_B_CENT = 50;
const MAERZ = Date.parse("2027-03-31T22:00:00.000Z");
const APRIL = Date.parse("2027-04-01T02:00:00.000Z");
const NEUER_ZEITRAUM = "2027-04-01";
const NUTZUNG_SQL = `SELECT cost_eur::float AS eur, spend_month_key AS monat, spend_month_cost_cents::int AS monatscent,
  budget_period_key AS zeitraum, budget_period_baseline_cents::int AS anker FROM usage WHERE tenant_id = $1`;
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

async function zweiInstanzen() {
  const { store: a, db, runner } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  const neuerAnruf = async () => {
    const call = a.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
    await a.persistCall(call.id);
    return call.id;
  };
  const callId = await neuerAnruf();
  const zweiterCallId = await neuerAnruf();
  await a.drainFlushes();
  const b = makePgStore(runner);
  await b.init();
  const { zustandsFunktionen } = await import("../../src/store.js");
  Object.assign(b, zustandsFunktionen(b));
  await b.leseCall(zweiterCallId);
  return { a, b, db, callId, zweiterCallId };
}

test("Die Kosten stehen nach der Buchung, einem Monats- und Zeitraumwechsel und dem Flush beider Instanzen genau einmal in der Nutzung", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: MAERZ });
  t.after(() => mock.timers.reset());
  const { a, b, db, callId, zweiterCallId } = await zweiInstanzen();

  assert.equal(await pflichtSchreibwegeVon(a).bucheAnrufKosten({ callId, tenantId: MANDANT, costCents: KOSTEN_CENT }), true);
  assert.equal(await pflichtSchreibwegeVon(b).bucheAnrufKosten({ callId: zweiterCallId, tenantId: MANDANT, costCents: ZWEITER_ANRUF_CENT }), true);
  mock.timers.setTime(APRIL);
  b.addVoiceUsageCostCents(MANDANT, EIGEN_B_CENT);
  b.stampBudgetPeriod(MANDANT, NEUER_ZEITRAUM);
  await a.drainFlushes();
  await b.drainFlushes();
  await a.drainFlushes();

  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  const gesamt = KOSTEN_CENT + ZWEITER_ANRUF_CENT + EIGEN_B_CENT;
  assert.deepEqual((await db.query(NUTZUNG_SQL, [MANDANT])).rows[0], {
    eur: gesamt / KOSTEN_CENT,
    monat: "2027-04",
    monatscent: EIGEN_B_CENT,
    zeitraum: NEUER_ZEITRAUM,
    anker: gesamt,
  });
});

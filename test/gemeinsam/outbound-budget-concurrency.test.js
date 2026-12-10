import { test } from "node:test";
import assert from "node:assert/strict";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const CFG = { platformSpendCapCents: 100 };
const RESERVE_CENTS = 60;
const RESERVE_ABLAUF_S = 600;

const { speicher: store } = await oeffneFassadeAufPglite();

async function reservieren(tenantId, callId) {
  const gespiegelt = await store.withStoreLock(() => store.tryReserveOutboundBudget(tenantId, RESERVE_CENTS, CFG));
  if (!gespiegelt) return false;
  const { capCents } = store.tenantBudgetSnapshot(tenantId, CFG);
  const inDatenbank = await store.budgetReservierung.reservieren({
    callId,
    tenantId,
    cents: RESERVE_CENTS,
    capCents,
    ablaufS: RESERVE_ABLAUF_S,
    cfg: CFG,
  });
  if (inDatenbank.reserviert) return true;
  await store.withStoreLock(() => store.releaseOutboundReserveCents(tenantId, RESERVE_CENTS));
  return false;
}

const reserveDesAnrufs = (tenantId, id) => ({ id, tenantId, reserveCents: RESERVE_CENTS, reserveReleased: false });

test("Atomaritaet/Kumulativitaet: 5 parallele Reservierungen -> genau 1x true, 4x false", async () => {
  const T1 = "tenant_concurrency_1";
  const anrufe = Array.from({ length: 5 }, (_, index) => `call_${T1}_${index}`);
  const attempts = await Promise.all(anrufe.map((callId) => reservieren(T1, callId)));
  const granted = attempts.filter(Boolean).length;
  assert.equal(granted, 1, "genau eine der 5 gleichzeitigen Reservierungen wird angenommen");
  assert.equal(store.reservationOf(T1), RESERVE_CENTS, "EINE Reserve gebucht, nicht 5x60");

  await store.releaseOutboundReserve(reserveDesAnrufs(T1, anrufe[attempts.indexOf(true)]));
});

test("Freigabe + Wiederreservierung: freigegebene Reserve laesst neuen Grant zu", async () => {
  const T2 = "tenant_concurrency_2";
  await reservieren(T2, "call_t2_erst");

  const call = reserveDesAnrufs(T2, "call_t2_erst");
  assert.equal(await store.releaseOutboundReserve(call), true, "Freigabe wirkt");
  assert.equal(store.reservationOf(T2), 0, "Ledger nach Freigabe leer");
  assert.equal(call.reserveReleased, true, "Idempotenz-Schloss gesetzt");

  const grantedAgain = await reservieren(T2, "call_t2_wieder");
  assert.equal(grantedAgain, true, "nach Freigabe ist eine neue Reservierung wieder moeglich");

  await store.releaseOutboundReserve(reserveDesAnrufs(T2, "call_t2_wieder"));
});

test("Idempotenz: eine zweite Freigabe desselben Calls ist ein No-Op (kein negativer Ledger)", async () => {
  const T3 = "tenant_concurrency_3";
  await reservieren(T3, "call_t3");

  const call = reserveDesAnrufs(T3, "call_t3");
  assert.equal(await store.releaseOutboundReserve(call), true, "erste Freigabe wirkt");
  assert.equal(await store.releaseOutboundReserve(call), false, "zweite Freigabe ist No-Op");
  assert.equal(store.reservationOf(T3), 0, "kein doppelter Abzug, kein negativer Ledger");
});

test("KS-P9: die Plattform-Summe sperrt nicht mehr - beide Tenants reservieren, jeder unter seiner Decke", async () => {
  const G1 = "tenant_concurrency_global_1";
  const G2 = "tenant_concurrency_global_2";

  const grantG1 = await reservieren(G1, "call_g1");
  assert.equal(grantG1, true, "G1 allein unter dem 1-EUR-Cap");

  const grantG2 = await reservieren(G2, "call_g2");
  assert.equal(
    grantG2,
    true,
    "G2 ist pro-Tenant frei (0.60 EUR < 1 EUR); die Summe mit G1 (1.20 EUR) sperrt seit KS-P9 nichts mehr",
  );
  assert.equal(store.reservationOf(G2), RESERVE_CENTS, "G2 hat tatsaechlich reserviert");

  for (const [tenantId, callId] of [
    [G1, "call_g1"],
    [G2, "call_g2"],
  ])
    await store.releaseOutboundReserve(reserveDesAnrufs(tenantId, callId));
});

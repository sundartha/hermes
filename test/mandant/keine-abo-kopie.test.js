import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const TENANT = "t_keine_abo_kopie";
const PERIODENENDE = 1893456000;

function runnerFuer(db) {
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(db) {
  const speicher = makePgStoreMitSperre(runnerFuer(db));
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

async function kundeMitAboAnlegen(db, tenantId) {
  await db.query(
    `INSERT INTO tenant (id, status, kyc_level, suspended_at, stripe_customer_id, stripe_payment_method_id,
       stripe_payment_method_type, stripe_subscription_id, stripe_plan_slug, stripe_current_period_end,
       stripe_current_period_start, stripe_cancel_at_period_end, abo_zustand,
       stripe_endet_am, number_release_pending, cancellation_mail_pending, cancellation_mail_received_at,
       cancellation_mail_language)
     VALUES ($1, 'active', 'card', '2026-12-01T00:00:00.000Z', 'cus_keine_kopie', 'pm_keine_kopie',
       'card', 'sub_keine_kopie', 'starter', $2, $3, true, 'aktiv',
       $2, true, true, '2026-12-02T00:00:00.000Z', 'de')`,
    [tenantId, PERIODENENDE, PERIODENENDE - 2592000],
  );
}

async function kycInDatenbank(db, tenantId) {
  const { rows } = await db.query(`SELECT kyc_level FROM tenant WHERE id = $1`, [tenantId]);
  return rows[0].kyc_level;
}

test("Abo, KYC-Stufe und Sperre eines Kunden, der nach dem Start dieser Instanz entstand, liest der Speicher aus der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await kundeMitAboAnlegen(db, TENANT);

  const abo = await speicher.tenantSubscription(TENANT);
  assert.equal(abo.subscriptionId, "sub_keine_kopie");
  assert.equal(abo.zustand, "aktiv");
  assert.equal(await speicher.kycReached(TENANT, KYC_LEVEL.CARD), true);
  assert.equal(await speicher.tenantSuspendedAt(TENANT), "2026-12-01T00:00:00.000Z");
});

test("Nach dem Schreiben von Abo, Stripe, KYC, Sperre und Vermerken über den Speicher stehen die Werte in der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [TENANT]);

  await speicher.stripeKundeSetzenFallsLeer(TENANT, "cus_geschrieben");
  await speicher.setTenantStripe(TENANT, { paymentMethodId: "pm_geschrieben", paymentMethodType: "sepa_debit" });
  await speicher.setTenantSubscription(TENANT, { subscriptionId: "sub_geschrieben", planSlug: "starter", zustand: "aktiv" });
  await speicher.setKycLevel(TENANT, KYC_LEVEL.CARD);
  await speicher.setSuspendedAtIfAbsent(TENANT);
  await speicher.setContractEndCleanupPending(TENANT, { numberReleasePending: true });
  await speicher.setCancellationMailPending(TENANT, { pending: true, receivedAt: "2026-12-03T00:00:00.000Z", sprache: "de" });

  const abo = await speicher.tenantSubscription(TENANT);
  assert.equal(abo.subscriptionId, "sub_geschrieben");
  assert.equal(abo.zustand, "aktiv");
  assert.deepEqual((await speicher.aboGelesen(TENANT)).stripe, {
    customerId: "cus_geschrieben",
    paymentMethodId: "pm_geschrieben",
    paymentMethodType: "sepa_debit",
  });
  assert.equal(await kycInDatenbank(db, TENANT), KYC_LEVEL.CARD);
  assert.ok(await speicher.tenantSuspendedAt(TENANT), "die Sperre steht in der Kundenzeile");
  assert.equal((await speicher.contractEndCleanupPending(TENANT)).numberReleasePending, true);
  assert.equal((await speicher.cancellationMailPending(TENANT)).pending, true);
});

test("Fehlt dem Betreiber-Mandanten in der Datenbank die KYC-Stufe, setzt der Start sie auf id_verified", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`UPDATE tenant SET kyc_level = NULL WHERE id = $1`, [BOOTSTRAP_TENANT_ID]);

  const speicher = await instanz(db);

  assert.equal(await kycInDatenbank(db, BOOTSTRAP_TENANT_ID), KYC_LEVEL.ID_VERIFIED);
  assert.equal(await speicher.kycReached(BOOTSTRAP_TENANT_ID, KYC_LEVEL.ID_VERIFIED), true);
});

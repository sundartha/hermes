import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const ABO_FELDER = Object.freeze([
  "kycLevel",
  "suspendedAt",
  "stripeCustomerId",
  "stripePaymentMethodId",
  "stripePaymentMethodType",
  "stripeSubscriptionId",
  "stripePlanSlug",
  "stripeCurrentPeriodEnd",
  "stripeCurrentPeriodStart",
  "stripeNumberSetupFeeExempt",
  "stripeCancelAtPeriodEnd",
  "stripeAboZustand",
  "stripeEndetAm",
  "numberReleasePending",
  "cancellationMailPending",
  "cancellationMailReceivedAt",
  "cancellationMailLanguage",
]);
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
       stripe_current_period_start, stripe_number_setup_fee_exempt, stripe_cancel_at_period_end, abo_zustand,
       stripe_endet_am, number_release_pending, cancellation_mail_pending, cancellation_mail_received_at,
       cancellation_mail_language)
     VALUES ($1, 'active', 'card', '2026-12-01T00:00:00.000Z', 'cus_keine_kopie', 'pm_keine_kopie',
       'card', 'sub_keine_kopie', 'starter', $2, $3, true, true, 'aktiv',
       $2, true, true, '2026-12-02T00:00:00.000Z', 'de')`,
    [tenantId, PERIODENENDE, PERIODENENDE - 2592000],
  );
}

function kopieVon(speicher, tenantId) {
  const objekt = speicher.load().tenants.find((t) => t.id === tenantId);
  assert.ok(objekt, `Kunde ${tenantId} fehlt in load().tenants`);
  return objekt;
}

function ohneAboFelder(objekt, wann) {
  const gefunden = ABO_FELDER.filter((feld) => Object.hasOwn(objekt, feld));
  assert.deepEqual(gefunden, [], `${wann}: das Kunden-Objekt im Speicher trägt noch eine Kopie von Abo, Stripe, KYC, Sperre oder Vermerk`);
}

async function kycInDatenbank(db, tenantId) {
  const { rows } = await db.query(`SELECT kyc_level FROM tenant WHERE id = $1`, [tenantId]);
  return rows[0].kyc_level;
}

test("Kriterium 8a: nach dem Start trägt das Kunden-Objekt keine Abo-Felder, der Speicher liest Abo und Sperre aus der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await kundeMitAboAnlegen(db, TENANT);

  const speicher = await instanz(db);

  ohneAboFelder(kopieVon(speicher, TENANT), "nach init()");
  ohneAboFelder(kopieVon(speicher, BOOTSTRAP_TENANT_ID), "Betreiber-Mandant nach init()");
  const abo = await speicher.tenantSubscription(TENANT);
  assert.equal(abo.subscriptionId, "sub_keine_kopie");
  assert.equal(abo.zustand, "aktiv");
  assert.equal(await speicher.kycReached(TENANT, KYC_LEVEL.CARD), true);
  assert.equal(await speicher.tenantSuspendedAt(TENANT), "2026-12-01T00:00:00.000Z");
});

test("Kriterium 8a: ein nach dem Start nachgeladener Kunde trägt im Speicher keine Abo-Felder", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await kundeMitAboAnlegen(db, TENANT);

  assert.equal(await speicher.ensureTenant(TENANT), true);

  ohneAboFelder(kopieVon(speicher, TENANT), "nach ensureTenant()");
  assert.equal((await speicher.tenantSubscription(TENANT)).subscriptionId, "sub_keine_kopie");
});

test("Kriterium 8a: nach dem Schreiben von Abo, Stripe, KYC, Sperre und Vermerken über den Speicher stehen die Werte nur in der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [TENANT]);
  const speicher = await instanz(db);

  await speicher.stripeKundeSetzenFallsLeer(TENANT, "cus_geschrieben");
  await speicher.setTenantStripe(TENANT, { paymentMethodId: "pm_geschrieben", paymentMethodType: "sepa_debit" });
  await speicher.setTenantSubscription(TENANT, { subscriptionId: "sub_geschrieben", planSlug: "starter", zustand: "aktiv" });
  await speicher.setKycLevel(TENANT, KYC_LEVEL.CARD);
  await speicher.setSuspendedAtIfAbsent(TENANT);
  await speicher.setContractEndCleanupPending(TENANT, { numberReleasePending: true });
  await speicher.setCancellationMailPending(TENANT, { pending: true, receivedAt: "2026-12-03T00:00:00.000Z", sprache: "de" });

  ohneAboFelder(kopieVon(speicher, TENANT), "nach den Schreibzugriffen");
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

test("Kriterium 8c: fehlt dem Betreiber-Mandanten in der Datenbank die KYC-Stufe, setzt der Start sie auf id_verified", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`UPDATE tenant SET kyc_level = NULL WHERE id = $1`, [BOOTSTRAP_TENANT_ID]);

  const speicher = await instanz(db);

  assert.equal(await kycInDatenbank(db, BOOTSTRAP_TENANT_ID), KYC_LEVEL.ID_VERIFIED);
  assert.equal(await speicher.kycReached(BOOTSTRAP_TENANT_ID, KYC_LEVEL.ID_VERIFIED), true);
});

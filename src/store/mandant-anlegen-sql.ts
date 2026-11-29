import type { Mandant } from "./zustand/mandant.ts";

type Wert = (mandant: Mandant) => unknown;

const wertOderNull =
  (feld: string): Wert =>
  (mandant) =>
    mandant[feld] ?? null;
const alsJson =
  (feld: string): Wert =>
  (mandant) =>
    mandant[feld] ? JSON.stringify(mandant[feld]) : null;

const SPALTEN: ReadonlyArray<readonly [string, Wert]> = [
  ["id", (mandant) => mandant.id],
  ["status", (mandant) => mandant.status],
  ["owner_name", wertOderNull("ownerName")],
  ["first_name", wertOderNull("firstName")],
  ["idp_subject", wertOderNull("idpSubject")],
  ["kyc_level", wertOderNull("kycLevel")],
  ["stripe_customer_id", wertOderNull("stripeCustomerId")],
  ["stripe_payment_method_id", wertOderNull("stripePaymentMethodId")],
  ["stripe_payment_method_type", wertOderNull("stripePaymentMethodType")],
  ["stripe_subscription_id", wertOderNull("stripeSubscriptionId")],
  ["stripe_plan_slug", wertOderNull("stripePlanSlug")],
  ["stripe_current_period_end", wertOderNull("stripeCurrentPeriodEnd")],
  ["stripe_current_period_start", wertOderNull("stripeCurrentPeriodStart")],
  ["stripe_number_setup_fee_exempt", wertOderNull("stripeNumberSetupFeeExempt")],
  ["country", wertOderNull("country")],
  ["default_language", wertOderNull("defaultLanguage")],
  ["timezone", wertOderNull("timezone")],
  ["private_number", wertOderNull("privateNumber")],
  ["number_provision_skip_reason", wertOderNull("numberProvisionSkipReason")],
  ["number_provision_skip_at", wertOderNull("numberProvisionSkipAt")],
  ["suspended_at", wertOderNull("suspendedAt")],
  ["stripe_activation_pending", wertOderNull("stripeActivationPending")],
  ["stripe_billing_hold", wertOderNull("billingHold")],
  ["stripe_billing_hold_due_at", wertOderNull("billingHoldDueAt")],
  ["stripe_period_credit_revoked", wertOderNull("stripePeriodCreditRevoked")],
  ["stripe_cancel_at_period_end", wertOderNull("stripeCancelAtPeriodEnd")],
  ["number_release_pending", wertOderNull("numberReleasePending")],
  ["workos_delete_pending", wertOderNull("workosDeletePending")],
  ["cancellation_mail_pending", wertOderNull("cancellationMailPending")],
  ["cancellation_mail_received_at", wertOderNull("cancellationMailReceivedAt")],
  ["newsletter_consent", wertOderNull("newsletterConsent")],
  ["newsletter_consent_at", wertOderNull("newsletterConsentAt")],
  ["newsletter_recipients", alsJson("newsletterRecipients")],
  ["newsletter_confirm_mail_log", alsJson("newsletterConfirmMailLog")],
];

const ANLEGEN_SQL = `INSERT INTO tenant (${SPALTEN.map(([spalte]) => spalte).join(", ")})
  VALUES (${SPALTEN.map((_, index) => `$${index + 1}`).join(", ")})
  ON CONFLICT (id) DO NOTHING`;

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<unknown>;
}

export interface MandantAnleger {
  zuruecksetzen: (kennungen: Iterable<string>) => void;
  alsBekannt: (kennung: string) => void;
  anlegen: (client: Client, mandanten: Mandant[]) => Promise<void>;
}

export function macheMandantAnleger(): MandantAnleger {
  const bekannt = new Set<string>();

  return {
    zuruecksetzen(kennungen) {
      bekannt.clear();
      for (const kennung of kennungen) bekannt.add(kennung);
    },
    alsBekannt(kennung) {
      bekannt.add(kennung);
    },
    async anlegen(client, mandanten) {
      for (const mandant of mandanten.filter(({ id }) => !bekannt.has(id))) {
        await client.query(
          ANLEGEN_SQL,
          SPALTEN.map(([, wert]) => wert(mandant)),
        );
        bekannt.add(mandant.id);
      }
    },
  };
}

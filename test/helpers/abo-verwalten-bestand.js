import { KUNDE, PREIS_KENNUNG, mitAngemeldetemKunden } from "./abo-verwalten-server.js";
import { monatszeile } from "../gemeinsam/stripe-bestand.js";
import { posten, stripeMitGedaechtnis } from "./stripe-mit-gedaechtnis.js";

export const PERIODE = Object.freeze({ beginn: 1767225600, ende: 1893456000 });
export const STARTER = Object.freeze({ id: PREIS_KENNUNG.starter, object: "price", unit_amount: 499, currency: "eur", product: "prod_starter" });
export const PRO = Object.freeze({ id: PREIS_KENNUNG.business, object: "price", unit_amount: 999, currency: "eur", product: "prod_pro" });
export const PRO_NEU = Object.freeze({ id: "price_pro_neu_verwalten", object: "price", unit_amount: 1999, currency: "eur", product: "prod_pro" });
export const PRO_VERKAUFT_NEU_ERKENNT_ALT = Object.freeze({ ...PREIS_KENNUNG, business: `${PRO_NEU.id},${PRO.id}` });
export const STARTER_MIT_STEUER = 594;
export const PRO_MIT_STEUER = 1189;

const VISA = Object.freeze({ id: "pm_visa", object: "payment_method", type: "card", card: { brand: "visa", last4: "4242" } });

export const abo = ({ preis = STARTER, periode = PERIODE, ...felder } = {}) => ({
  id: KUNDE.abo,
  object: "subscription",
  customer: KUNDE.stripe,
  status: "active",
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  automatic_tax: { enabled: true },
  discounts: [],
  schedule: null,
  pending_update: null,
  latest_invoice: null,
  default_payment_method: VISA.id,
  items: { object: "list", data: [posten(preis, { periode })] },
  metadata: {},
  ...felder,
});

export const bezahlterMonat = (amount) => ({
  id: "in_laufender_monat",
  object: "invoice",
  customer: KUNDE.stripe,
  parent: { type: "subscription_details", subscription_details: { subscription: KUNDE.abo } },
  created: PERIODE.beginn,
  currency: "eur",
  total: amount,
  amount_remaining: 0,
  status: "paid",
  lines: { object: "list", has_more: false, data: [monatszeile(amount)] },
});

const stripeKunde = { id: KUNDE.stripe, object: "customer", invoice_settings: { default_payment_method: null } };

export const stripeMit = ({ naechsterBetrag, ...rest }) =>
  stripeMitGedaechtnis({
    ...rest,
    objekte: [VISA, STARTER, PRO, PRO_NEU, stripeKunde],
    naechsterBetrag: naechsterBetrag ?? { [KUNDE.abo]: { amount_due: STARTER_MIT_STEUER } },
  });

export const LAUFENDE_KOPIE = Object.freeze({
  subscriptionId: KUNDE.abo,
  planSlug: "starter",
  currentPeriodEnd: PERIODE.ende,
  cancelAtPeriodEnd: false,
  zustand: "aktiv",
});

export const mitKunde = (optionen, lauf) => mitAngemeldetemKunden({ kopie: LAUFENDE_KOPIE, ...optionen }, lauf);

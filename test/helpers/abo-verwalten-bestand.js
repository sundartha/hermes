import { KUNDE, PREIS_KENNUNG, mitAngemeldetemKunden } from "./abo-verwalten-server.js";
import { posten, stripeMitGedaechtnis } from "./stripe-mit-gedaechtnis.js";

export const VORPERIODE = 1764547200;
export const PERIODE = Object.freeze({ beginn: 1767225600, ende: 1893456000 });
export const FOLGEPERIODE = Object.freeze({ beginn: PERIODE.ende, ende: 1896134400 });
export const STARTER = Object.freeze({ id: PREIS_KENNUNG.starter, object: "price", unit_amount: 499, currency: "eur" });
export const PRO = Object.freeze({ id: PREIS_KENNUNG.business, object: "price", unit_amount: 999, currency: "eur" });
export const PRO_NEU = Object.freeze({ id: "price_pro_neu_verwalten", object: "price", unit_amount: 1999, currency: "eur" });
export const PRO_VERKAUFT_NEU_ERKENNT_ALT = Object.freeze({ ...PREIS_KENNUNG, business: `${PRO_NEU.id},${PRO.id}` });
export const STARTER_MIT_STEUER = 594;
export const PRO_MIT_STEUER = 1189;
export const ZEITPLAN = "sub_sched_kunde";
export const FREMD = Object.freeze({ kunde: "cus_fremd", abo: "sub_fremd", rechnung: "in_fremd" });

export const VISA = Object.freeze({ id: "pm_visa", object: "payment_method", type: "card", card: { brand: "visa", last4: "4242" } });
export const MASTERCARD = Object.freeze({ id: "pm_mastercard", object: "payment_method", type: "card", card: { brand: "mastercard", last4: "5555" } });
export const LASTSCHRIFT = Object.freeze({ id: "pm_sepa", object: "payment_method", type: "sepa_debit", sepa_debit: { last4: "3000" } });
export const PAYPAL = Object.freeze({ id: "pm_paypal", object: "payment_method", type: "paypal", paypal: { payer_email: "kunde@paypal.invalid" } });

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

const ZUSATZPREIS = Object.freeze({ id: "price_zusatz_verwalten", object: "price", unit_amount: 300, currency: "eur" });

export const mitZweitemPosten = (grundlage) => {
  const [erster] = grundlage.items.data;
  return { ...grundlage, items: { ...grundlage.items, data: [erster, { ...erster, id: "si_zusatz", price: ZUSATZPREIS }] } };
};

const vollstaendigeRechnung = (felder) => ({
  id: "in_bezahlt",
  object: "invoice",
  customer: KUNDE.stripe,
  parent: { type: "subscription_details", subscription_details: { subscription: KUNDE.abo } },
  created: PERIODE.beginn,
  total: STARTER_MIT_STEUER,
  amount_due: STARTER_MIT_STEUER,
  currency: "eur",
  status: "paid",
  invoice_pdf: "https://pay.stripe.test/in_bezahlt/pdf",
  ...felder,
});

const NOCH_ZU_ZAHLEN = new Set(["draft", "open", "uncollectible"]);

export function rechnung(felder) {
  const angaben = vollstaendigeRechnung(felder);
  const rest = NOCH_ZU_ZAHLEN.has(angaben.status) ? angaben.amount_due : 0;
  return { amount_remaining: rest, ...angaben };
}

export const zeitplan = (phasen, laufende = 0) => ({
  id: ZEITPLAN,
  object: "subscription_schedule",
  customer: KUNDE.stripe,
  subscription: KUNDE.abo,
  status: "active",
  end_behavior: "release",
  current_phase: { start_date: phasen[laufende].start_date, end_date: phasen[laufende].end_date },
  phases: phasen,
});

export const stripeKunde = (karte = null) => ({ id: KUNDE.stripe, object: "customer", invoice_settings: { default_payment_method: karte } });

export const stripeMit = ({ kundenkarte, objekte = [], naechsterBetrag, ...rest }) =>
  stripeMitGedaechtnis({
    ...rest,
    objekte: [VISA, MASTERCARD, LASTSCHRIFT, PAYPAL, STARTER, PRO, PRO_NEU, stripeKunde(kundenkarte), ...objekte],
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

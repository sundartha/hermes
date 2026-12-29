export const PERIODE = Object.freeze({ beginn: 1767225600, ende: 1893456000 });
export const VORPERIODE = Object.freeze({ beginn: 1764547200, ende: PERIODE.beginn });
export const FOLGEPERIODE = Object.freeze({ beginn: PERIODE.ende, ende: 1896134400 });
export const STARTER = Object.freeze({ id: "price_starter_nachbau", unit_amount: 499, currency: "eur", product: "prod_starter" });
export const PLUS = Object.freeze({ id: "price_plus_nachbau", unit_amount: 1999, currency: "eur", product: "prod_plus" });
export const PRO = Object.freeze({ id: "price_pro_nachbau", unit_amount: 999, currency: "eur", product: "prod_pro" });
export const PAKET_PREISE = Object.freeze({
  klein: { id: "price_paket_klein_nachbau", unit_amount: 599, currency: "eur", type: "one_time" },
  mittel: { id: "price_paket_mittel_nachbau", unit_amount: 1299, currency: "eur", type: "one_time" },
  gross: { id: "price_paket_gross_nachbau", unit_amount: 2299, currency: "eur", type: "one_time" },
});
export const STARTER_MIT_STEUER = 594;
export const GEKUENDIGT = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende, canceled_at: PERIODE.beginn });

const NEUE_KARTE = Object.freeze({ brand: "mastercard", exp_month: 6, exp_year: 2032, funding: "credit", last4: "5555" });
const KARTE = Object.freeze({ brand: "visa", exp_month: 12, exp_year: 2031, funding: "credit", last4: "4242" });

export const kennungenVon = (name) =>
  Object.freeze({ kunde: `cus_${name}`, abo: `sub_${name}`, karte: `pm_${name}`, rechnung: `in_${name}`, zeitplan: `sub_sched_${name}`, neueKarte: `pm_neu_${name}`, einrichtung: `seti_${name}` });

export const aboVon = (name, felder = {}) => {
  const { kunde, abo, karte } = kennungenVon(name);
  return {
    id: abo,
    customer: kunde,
    status: "active",
    automatic_tax: { enabled: true },
    default_payment_method: karte,
    items: { data: [{ price: STARTER.id, current_period_start: PERIODE.beginn, current_period_end: PERIODE.ende }] },
    ...felder,
  };
};

export const monatszeile = (amount, { beginn, ende } = PERIODE) => ({
  id: "il_monat",
  object: "line_item",
  amount,
  currency: "eur",
  discount_amounts: [],
  discountable: true,
  discounts: [],
  livemode: false,
  metadata: {},
  parent: { type: "subscription_item_details", subscription_item_details: { proration: false, subscription_item: "si_bestand" } },
  period: { start: beginn, end: ende },
  quantity: 1,
  subtotal: amount,
});
const zeilenliste = (...data) => ({ object: "list", has_more: false, url: "/v1/invoices/in_bestand/lines", data });

export const rechnungVon = (name, felder = {}) => {
  const { kunde, abo, rechnung } = kennungenVon(name);
  return {
    id: rechnung,
    customer: kunde,
    parent: { type: "subscription_details", subscription_details: { subscription: abo } },
    created: PERIODE.beginn,
    currency: "eur",
    total: STARTER_MIT_STEUER,
    amount_due: STARTER_MIT_STEUER,
    amount_remaining: 0,
    status: "paid",
    invoice_pdf: `https://pay.stripe.test/${rechnung}/pdf`,
    lines: zeilenliste(monatszeile(STARTER.unit_amount)),
    ...felder,
  };
};

export const offeneRechnungVon = (name, felder) => rechnungVon(name, { status: "open", amount_remaining: STARTER_MIT_STEUER, ...felder });

export const wechselvorschauVon = (name, felder = {}) => ({ id: kennungenVon(name).abo, price: PRO.id, total: 397, amount_due: 297, ...felder });

export const starterBestand = (name, bestand = {}) => {
  const { kunde, karte } = kennungenVon(name);
  return {
    preise: [STARTER, PLUS, PRO],
    zahlungsmittel: [{ id: karte, type: "card", card: KARTE }],
    kunden: [{ id: kunde, invoice_settings: { default_payment_method: null } }],
    abos: [aboVon(name)],
    zeitplaene: [],
    rechnungen: [rechnungVon(name)],
    ...bestand,
  };
};

export const postenZu = ({ id }, { beginn, ende } = PERIODE) => ({ data: [{ price: id, current_period_start: beginn, current_period_end: ende }] });
export const phaseZu = ({ id }, { beginn, ende }) => ({ start_date: beginn, end_date: ende, items: [{ price: id }] });

export function bestandMitZeitplan(name, phasen, felder) {
  const { kunde: customer, abo: subscription, zeitplan } = kennungenVon(name);
  return starterBestand(name, {
    abos: [aboVon(name, { schedule: zeitplan, ...felder })],
    zeitplaene: [{ id: zeitplan, customer, subscription, phases: phasen }],
  });
}

export const mitNeuerKarte = (name, bestand, felder) => ({ ...bestand, zahlungsmittel: [...bestand.zahlungsmittel, { id: kennungenVon(name).neueKarte, type: "card", card: NEUE_KARTE, ...felder }] });
export function mitEingerichteterKarte(name, bestand, felder) {
  const { kunde: customer, neueKarte, einrichtung } = kennungenVon(name);
  return { ...mitNeuerKarte(name, bestand, { customer }), einrichtungen: [{ id: einrichtung, customer, status: "succeeded", payment_method: neueKarte, ...felder }] };
}

export const ueberfaelligerBestand = (name, { abo: felder, ...bestand } = {}) =>
  starterBestand(name, {
    abos: [aboVon(name, { status: "past_due", latest_invoice: kennungenVon(name).rechnung, ...felder })],
    rechnungen: [offeneRechnungVon(name)],
    ...bestand,
  });

export const proBestand = (name, felder) => starterBestand(name, { abos: [aboVon(name, { items: postenZu(PRO), ...felder })] });
export const proMitVorgemerktemStarter = (name, felder) => bestandMitZeitplan(name, [phaseZu(PRO, PERIODE), phaseZu(STARTER, FOLGEPERIODE)], { items: postenZu(PRO), ...felder });
export const starterMitUnbezahltemWechselZuPro = (name, felder) => ({
  abos: [aboVon(name, { pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: kennungenVon(name).rechnung, ...felder })],
  rechnungen: [rechnungVon(name, { status: "open", total: 1189, amount_due: 1189, amount_remaining: 1189 })],
});
export const kopieVon = (name, felder = {}) => ({ subscriptionId: kennungenVon(name).abo, planSlug: "starter", currentPeriodEnd: PERIODE.ende, cancelAtPeriodEnd: false, zustand: "aktiv", ...felder });
export const gekuendigteKopieVon = (name, felder = {}) => kopieVon(name, { cancelAtPeriodEnd: true, endetAm: PERIODE.ende, ...felder });

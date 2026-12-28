export const PERIODE = Object.freeze({ beginn: 1767225600, ende: 1893456000 });
export const FOLGEPERIODE = Object.freeze({ beginn: PERIODE.ende, ende: 1896134400 });
export const STARTER = Object.freeze({ id: "price_starter_nachbau", unit_amount: 499, currency: "eur" });
export const PRO = Object.freeze({ id: "price_pro_nachbau", unit_amount: 999, currency: "eur" });
export const STARTER_MIT_STEUER = 594;

const KARTE = Object.freeze({ brand: "visa", exp_month: 12, exp_year: 2031, funding: "credit", last4: "4242" });

export const kennungenVon = (name) =>
  Object.freeze({ kunde: `cus_${name}`, abo: `sub_${name}`, karte: `pm_${name}`, rechnung: `in_${name}`, zeitplan: `sub_sched_${name}` });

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
    ...felder,
  };
};

export const wechselvorschauVon = (name, felder = {}) => ({ id: kennungenVon(name).abo, price: PRO.id, total: 397, amount_due: 297, ...felder });

export const starterBestand = (name, bestand = {}) => {
  const { kunde, karte } = kennungenVon(name);
  return {
    preise: [STARTER, PRO],
    zahlungsmittel: [{ id: karte, type: "card", card: KARTE }],
    kunden: [{ id: kunde, invoice_settings: { default_payment_method: null } }],
    abos: [aboVon(name)],
    zeitplaene: [],
    rechnungen: [rechnungVon(name)],
    ...bestand,
  };
};

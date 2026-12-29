import assert from "node:assert/strict";

import { laufenderStandAus, laufendesAboAus } from "../../src/billing/abo-lage.ts";
import { PERIODE, PLUS, PRO, STARTER } from "./stripe-bestand.js";

export { VORPERIODE } from "./stripe-bestand.js";

export const TARIFE = new Map([[STARTER.id, "starter"], [PLUS.id, "plus"], [PRO.id, "business"]]);
export const UNBEKANNTER_PREIS = Object.freeze({ id: "price_unbekannt", unit_amount: 499, currency: "eur", product: "prod_unbekannt" });
export const VISA = Object.freeze({ id: "pm_visa", type: "card", card: { last4: "4242" } });

export const kunde = (karte = null) => ({ id: "cus_1", invoice_settings: { default_payment_method: karte } });
export const posten = (preis, ende = PERIODE.ende) => ({ data: [{ id: "si_1", price: preis, current_period_start: PERIODE.beginn, current_period_end: ende }] });
export const phase = (preis, { beginn, ende }) => ({ start_date: beginn, end_date: ende, items: [{ price: preis.id }] });
export const zeitplan = (...phases) => ({ id: "sub_sched_1", phases });

export const abo = ({ preis = STARTER, ...felder } = {}) => ({
  id: "sub_1",
  status: "active",
  customer: kunde(),
  items: posten(preis),
  schedule: null,
  cancel_at_period_end: false,
  cancel_at: null,
  pending_update: null,
  latest_invoice: null,
  automatic_tax: { enabled: true },
  metadata: {},
  default_payment_method: VISA,
  ...felder,
});

export function laufendVon(felder) {
  const beiStripe = abo(felder);
  const stand = laufenderStandAus([beiStripe], TARIFE);
  assert.equal(stand.ok, true, `Testaufbau: das Abo läuft, bekam: ${JSON.stringify(stand)}`);
  return laufendesAboAus(stand.wert, beiStripe);
}

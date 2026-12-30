import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";

const JETZT = 1782907200;
const WECHSEL = Object.freeze({ abo: "sub_1", posten: "si_1", preis: "price_pro", prorationDate: JETZT, gutschrift: { cents: 250, produkt: "prod_starter", waehrung: "eur" } });
const KAUF = Object.freeze({ tenantRef: "t_1", customerId: "cus_1", priceId: "price_starter", planSlug: "starter", returnUrl: "https://messnamen.test/zurueck" });

const stripeScheitertImmer = await starteNachbau({ after }, {}, { fehlerquote: 100 });
const [{ stripeBilling }] = await importNachUmgebung(stripeScheitertImmer.umgebungFuerHermes, () => import("../../src/billing/eingang.ts"));

const VORGANG_JE_METHODE = [
  ["kunde-anlegen", () => stripeBilling.createCustomer({ tenantRef: "t_1" })],
  ["kunde-email-aendern", () => stripeBilling.updateCustomerEmail("cus_1", "kunde@messnamen.invalid")],
  ["checkout-abo-anlegen", () => stripeBilling.createSubscriptionCheckoutSession(KAUF)],
  ["checkout-offene-lesen", () => stripeBilling.listOpenCheckoutSessions("cus_1")],
  ["checkout-abgeschlossene-lesen", () => stripeBilling.listCompletedCheckoutSessions("cus_1")],
  ["checkout-ungueltig-machen", () => stripeBilling.expireCheckoutSession("cs_1")],
  ["checkout-sitzung-lesen", () => stripeBilling.retrieveCheckoutSession("cs_1")],
  ["checkout-sitzung-festhalten", () => stripeBilling.setCheckoutSessionMetadata("cs_1", { zustimmung: "ja" })],
  ["abo-stand-lesen", () => stripeBilling.retrieveSubscriptionDetails("sub_1")],
  ["rechnungen-lesen", () => stripeBilling.listCustomerInvoices("cus_1")],
  ["rechnung-vorschau", () => stripeBilling.previewNextInvoice({ subscription: "sub_1" })],
  ["tarifwechsel-vorschau", () => stripeBilling.previewPlanChange(WECHSEL)],
  ["abo-kuendigung-aendern", () => stripeBilling.setSubscriptionCancellation("sub_1", { cancel_at_period_end: "true" })],
  ["zeitplan-loesen", () => stripeBilling.releaseSubscriptionSchedule("sub_sched_1")],
  ["zeitplan-anlegen", () => stripeBilling.createSubscriptionSchedule("sub_1")],
  ["zeitplan-aendern", () => stripeBilling.updateSubscriptionSchedule("sub_sched_1", { end_behavior: "release" })],
  ["abo-merkmal-setzen", () => stripeBilling.setSubscriptionMetadata("sub_1", { pro_auftrag: "1:laufend" })],
  ["rechnung-stornieren", () => stripeBilling.voidInvoice("in_1")],
  ["einmalrechnung-anlegen", () => stripeBilling.createOneTimeInvoice({ kunde: "cus_1", merkmale: { minutenpaket: "small" }, mitSteuer: true, schluessel: "kauf_1" })],
  ["rechnungsposten-anlegen", () => stripeBilling.addInvoiceItem({ kunde: "cus_1", rechnung: "in_1", preis: "price_small", schluessel: "kauf_1:posten" })],
  ["rechnung-abschliessen", () => stripeBilling.finalizeInvoice("in_1")],
  ["rechnung-bezahlen", () => stripeBilling.payInvoice("in_1", "pm_1")],
  ["zahlung-bestaetigen", () => stripeBilling.confirmPayment({ zahlung: "pi_1", zahlungsmittel: "pm_1" })],
  ["zahlungsmittel-einrichtung-anlegen", () => stripeBilling.createSetupIntent("cus_1")],
  ["zahlungsmittel-einrichtung-lesen", () => stripeBilling.retrieveSetupIntent("seti_1")],
  ["abo-zahlungsmittel-setzen", () => stripeBilling.setSubscriptionPaymentMethod("sub_1", "pm_1")],
  ["tarifwechsel", () => stripeBilling.changeSubscriptionPlan(WECHSEL)],
  ["rechnung-lesen", () => stripeBilling.retrieveInvoice("in_1")],
  ["zahlart-lesen", () => stripeBilling.retrievePaymentMethodType("pm_1")],
  ["preis-lesen", () => stripeBilling.retrievePriceAmount("price_starter")],
];

for (const [vorgang, rufeStripe] of VORGANG_JE_METHODE) {
  test(`Scheitert bei Stripe „${vorgang}“, sieht der Betreiber genau einen Fehler unter diesem Namen`, async () => {
    const bisher = (await stripeScheitertImmer.anfragen()).length;
    const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
      await Promise.allSettled([rufeStripe()]);
      await telemetrie.spuele();
      return zaehlerPunkte(exporte);
    });

    assert.deepEqual(punkte, [{ anbieter: "stripe", vorgang, ergebnis: "fehler", wert: 1 }]);
    assert.equal((await stripeScheitertImmer.anfragen()).length - bisher, 1, "Stripe wurde genau einmal gefragt");
  });
}

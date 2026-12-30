import assert from "node:assert/strict";
import { after, test } from "node:test";

import { PRO, STARTER } from "../gemeinsam/stripe-bestand.js";
import { kontingentAus } from "../helpers/freie-minuten.js";
import { deutschesAbo, proAbo, starteMailAblauf } from "./kundenmail-ablauf.js";

const STARTER_FUER_7_99 = Object.freeze({ id: "price_starter_heute_verkauft", unit_amount: 799, currency: "eur", product: "prod_starter" });
const STARTER_FUER_9_99 = Object.freeze({ id: "price_starter_zuvor_verkauft", unit_amount: 999, currency: "eur", product: "prod_starter" });
const STARTER_PREISE = [STARTER_FUER_7_99.id, STARTER_FUER_9_99.id, STARTER.id].join(",");
const starterFuer799 = deutschesAbo(STARTER_FUER_7_99);
const starterFuer999 = deutschesAbo(STARTER_FUER_9_99);

const { kauft, mailsAn, nachbau, stripeMeldet } = await starteMailAblauf({ after }, {
  abrechnung: {
    stripeStarterPriceId: STARTER_PREISE,
    minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "20,25,30", MINUTEN_PRO: "100", STRIPE_STARTER_PRICE_ID: STARTER_PREISE, STRIPE_BUSINESS_PRICE_ID: PRO.id }),
  },
});
await nachbau.legeStripeBestandAn({ preise: [STARTER_FUER_7_99, STARTER_FUER_9_99] });

const angabenDerLetztenMail = async (name) => {
  const { text } = (await mailsAn(name)).at(-1);
  return text.split("\n").filter((zeile) => /^(Tarif|Bisher|Jetzt|Preis|Enthalten):/.test(zeile));
};

test("Der Kunde kauft Starter zum heutigen Preis von 7,99 €: die Vertragsbestätigung nennt Gesprächszeit für jeden Monat und keine Minutenzahl", async () => {
  await kauft("heutiger_preis", starterFuer799("heutiger_preis"));

  assert.deepEqual(await angabenDerLetztenMail("heutiger_preis"), ["Tarif: Hermes Starter", "Preis: 7,99 € im Monat", "Enthalten: 1 Rufnummer, Gesprächszeit für jeden Monat"]);
});

test("Der Kunde hat Starter für 9,99 € gekauft, heute kostet Starter 7,99 €: die Vertragsbestätigung nennt nur die Rufnummer, weder Minuten noch einen Vergleich", async () => {
  await kauft("frueherer_preis", starterFuer999("frueherer_preis"));

  assert.deepEqual(await angabenDerLetztenMail("frueherer_preis"), ["Tarif: Hermes Starter", "Preis: 9,99 € im Monat", "Enthalten: 1 Rufnummer"]);
});

test("Ein Starter-Kunde wechselt zu Pro mit den heutigen 100 Minuten: die Mail nennt 5-mal so viel Gesprächszeit wie Starter und keine Minutenzahl", async () => {
  await kauft("zu_pro", starterFuer799("zu_pro"));
  await stripeMeldet(proAbo("zu_pro"));

  assert.deepEqual(await angabenDerLetztenMail("zu_pro"), ["Bisher: Hermes Starter", "Jetzt: Hermes Pro", "Preis: 9,99 € im Monat", "Enthalten: 5-mal so viel Gesprächszeit wie Starter, jeden Monat"]);
});

test("Ein Pro-Kunde hatte den Wechsel zu Starter für 9,99 € vorgemerkt, heute kostet Starter 7,99 €: gilt der Wechsel, nennt die Mail weder Minuten noch einen Vergleich", async () => {
  await kauft("vorgemerkt", proAbo("vorgemerkt"));
  await stripeMeldet(starterFuer999("vorgemerkt"));

  assert.deepEqual(await angabenDerLetztenMail("vorgemerkt"), ["Bisher: Hermes Pro", "Jetzt: Hermes Starter", "Preis: 9,99 € im Monat"]);
});

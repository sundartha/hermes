import assert from "node:assert/strict";
import { test } from "node:test";

import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { aboVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const EREIGNISSE = "GET /v1/events";
const ABOS = "GET /v1/subscriptions";
const KUNDENDATEN_BEI_STRIPE = /^\/v1\/(events|customers|subscriptions|invoices|payment_methods|checkout)\b/;

const KUNDEN = [
  { id: "t_bezahlt", status: "active", kycLevel: "card", ownerName: "Bea Zahlt", stripeCustomerId: "cus_bezahlt", stripeSubscriptionId: "sub_bezahlt" },
  { id: "t_offen", status: "active", kycLevel: "card", ownerName: "Olaf Offen", stripeCustomerId: "cus_offen", stripeSubscriptionId: "sub_offen" },
];
const ZAHLUNGSSTAND = [
  { text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = 't_bezahlt'", werte: [] },
  { text: "UPDATE tenant SET abo_zustand = 'zahlung_offen' WHERE id = 't_offen'", werte: [] },
];

test("Startet ein Server mit zahlenden Kunden, fragt er Stripe nach keinem Kunden, keinem Abo und keinem Ereignis; das macht erst der stündliche Abgleich", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.legeStripeBestandAn(starterBestand("bezahlt"));
  await nachbau.legeStripeBestandAn(starterBestand("offen", { abos: [aboVon("offen", { status: "past_due" })] }));
  const abfragenZuKunden = async () =>
    (await nachbau.anfragen()).filter(({ pfad }) => KUNDENDATEN_BEI_STRIPE.test(pfad)).map(({ methode, pfad }) => `${methode} ${pfad}`);
  const vorDemStart = (await abfragenZuKunden()).length;

  const srv = await starteHermesAufTestdatenbank({
    env: { ...nachbau.umgebungFuerHermes, SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, ...UHR_STEHT_AB_DEM_START },
    seed: seedState({ tenants: KUNDEN }),
    vorStart: ZAHLUNGSSTAND,
  });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  assert.deepEqual((await abfragenZuKunden()).slice(vorDemStart), [], "der Start fragt bei Stripe keine Kundendaten ab");

  await srv.hintergrund.starte("abgleich");
  const vomAbgleich = (await abfragenZuKunden()).slice(vorDemStart);
  assert.equal(vomAbgleich.filter((abfrage) => abfrage === EREIGNISSE).length, 1, `der Abgleich fragt die Ereignisse genau einmal ab: ${vomAbgleich.join(", ")}`);
  assert.ok(vomAbgleich.includes(ABOS), `der Abgleich liest das Abo des Kunden mit offener Zahlung: ${vomAbgleich.join(", ")}`);
});

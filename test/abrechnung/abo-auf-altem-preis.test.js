import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  PRO_NEU,
  PRO_VERKAUFT_NEU_ERKENNT_ALT,
  STARTER,
  STARTER_MIT_STEUER,
  abo,
  bezahlterMonat,
  mitKunde,
  stripeMit,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF } from "../helpers/stripe-mit-gedaechtnis.js";
import { NEUER_ZEITPLAN, jetztS } from "../helpers/stripe-zeitplaene.js";

const STAND = "/api/self-service/billing/subscription";
const UEBERSICHT = "/api/self-service/state";
const ERLEDIGT = { status: 200, body: { status: "done" } };
const ZEHN_MINUTEN_S = 600;
const KURZ_VOR_MONATSENDE = PERIODE.ende - ZEHN_MINUTEN_S;
const WECHSELBETRAG = Object.freeze({ total: 397, amount_due: 297 });
const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business" });

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: KURZ_VOR_MONATSENDE * 1000 });

const stripeMitAbo = (felder) =>
  stripeMit({
    abos: [abo(felder)],
    rechnungen: [bezahlterMonat(499)],
    wechselBetrag: WECHSELBETRAG,
    naechsterBetrag: {
      [KUNDE.abo]: { amount_due: PRO_MIT_STEUER },
      [NEUER_ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
    },
  });
const stripeMitAltemPro = () => stripeMitAbo({ preis: PRO });
const kundeMitZweiProPreisen = (optionen, lauf) => mitKunde({ preise: PRO_VERKAUFT_NEU_ERKENNT_ALT, kopie: PRO_KOPIE, ...optionen }, lauf);

function laufenderPreis(stripe) {
  const [{ price }] = stripe.objekt(KUNDE.abo).items.data;
  return price.id;
}

async function abonnement({ hole }) {
  const { status, body } = await hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  return body.subscription;
}

async function stripeMeldetAbo(h, stripe) {
  const ereignis = {
    id: `evt_abo_${stripe.aufrufe.length}`,
    type: "customer.subscription.updated",
    created: jetztS(),
    data: { object: stripe.objekt(KUNDE.abo) },
  };
  assert.equal((await h.melde(ereignis)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

test("Stripe meldet ein laufendes Abo auf dem alten Pro-Preis: die Übersicht zeigt Pro, aktiv, mit 120 Minuten", async () => {
  const stripe = stripeMitAltemPro();
  await kundeMitZweiProPreisen({ stripe, kopie: { ...LAUFENDE_KOPIE, zustand: "zahlung_offen" } }, async (h) => {
    await stripeMeldetAbo(h, stripe);
    const { subscription, quota } = (await h.hole(UEBERSICHT)).body;
    assert.deepEqual(
      { planSlug: subscription.planSlug, zustand: subscription.zustand, minuten: quota.includedMinutes },
      { planSlug: "business", zustand: "aktiv", minuten: 120 },
    );
  });
});

test("„Dein Abo“ auf dem alten Pro-Preis: der Kunde sieht Pro für 9,99 €, obwohl Pro neu 36,99 € kostet", async () => {
  await kundeMitZweiProPreisen({ stripe: stripeMitAltemPro() }, async (h) => {
    const { planSlug, priceCents } = await abonnement(h);
    assert.deepEqual({ planSlug, priceCents }, { planSlug: "business", priceCents: 999 });
  });
});

test("Pro auf dem alten Preis, Kündigen und Zurücknehmen: beides gelingt, danach läuft das Abo auf dem alten Preis weiter", async () => {
  const stripe = stripeMitAltemPro();
  await kundeMitZweiProPreisen({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(`${STAND}/cancel`), ERLEDIGT);
    assert.equal((await abonnement(h)).cancelAt, PERIODE.ende, "die Kündigung gilt zum Ende des bezahlten Monats");
    assert.deepEqual(await h.sende(`${STAND}/resume`), ERLEDIGT);
    const { planSlug, cancelAt, priceCents } = await abonnement(h);
    assert.deepEqual({ planSlug, cancelAt, priceCents }, { planSlug: "business", cancelAt: null, priceCents: 999 });
  });
  assert.equal(laufenderPreis(stripe), PRO.id);
});

test("Pro auf dem alten Preis, Wechsel zu Starter: bis zum Monatsende gilt der alte Preis, danach Starter, verrechnet wird nichts", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAltemPro();
  await kundeMitZweiProPreisen({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(`${STAND}/downgrade`), ERLEDIGT);
    const { planSlug, priceCents, scheduledChange } = await abonnement(h);
    assert.deepEqual(
      { planSlug, priceCents, scheduledChange },
      { planSlug: "business", priceCents: 999, scheduledChange: { planSlug: "starter", at: PERIODE.ende } },
    );
  });
  const preiseDerPhasen = stripe.objekt(NEUER_ZEITPLAN).phases.map(({ items }) => items[0].price);
  assert.deepEqual(preiseDerPhasen, [PRO.id, STARTER.id], "Preise der laufenden und der nächsten Phase");
  assert.deepEqual(stripe.verrechnungen, []);
  assert.deepEqual(stripe.wechselrechnungen(), []);
});

test("Pro auf dem alten Preis, Wechsel zu Starter, dann „Bei Pro bleiben“: das Abo läuft auf dem alten Preis weiter, auch nach dem Monatsende", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAltemPro();
  await kundeMitZweiProPreisen({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(`${STAND}/downgrade`), ERLEDIGT);
    assert.deepEqual(await h.sende(`${STAND}/keep-pro`), ERLEDIGT);
    assert.equal(laufenderPreis(stripe), PRO.id, "Preis gleich nach dem Zurücknehmen");

    t.mock.timers.tick(2 * ZEHN_MINUTEN_S * 1000);
    stripe.naechstePeriode();
    await stripeMeldetAbo(h, stripe);
    const { planSlug, priceCents, scheduledChange } = await abonnement(h);
    assert.deepEqual({ planSlug, priceCents, scheduledChange }, { planSlug: "business", priceCents: 999, scheduledChange: null });
  });
});

test("Pro läuft schon auf dem alten Preis, der Kunde klickt im alten Tab auf „Wechsel zu Pro“: Erfolg, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAltemPro();
  await kundeMitZweiProPreisen({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(`${STAND}/upgrade`, { body: { prorationDate: jetztS(), creditCents: 0 } }), ERLEDIGT);
  });
  assert.deepEqual(stripe.schreibzugriffe(), [], "der Kunde wird nicht auf den neuen Preis umgestellt");
});

test("Starter wechselt zu Pro, das einen neuen und einen alten Preis hat: die Vorschau rechnet mit dem neuen, und das Abo läuft danach auf dem neuen", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAbo({ preis: STARTER });
  await kundeMitZweiProPreisen({ stripe, kopie: LAUFENDE_KOPIE }, async (h) => {
    const vorschau = await h.hole(`${STAND}/upgrade-preview`);
    assert.equal(vorschau.status, 200, `der Kunde sieht den Betrag, Antwort: ${JSON.stringify(vorschau.body)}`);
    const angefragt = stripe.aufrufe.filter(({ name }) => name === STRIPE_AUFRUF.VORSCHAU).map(({ felder }) => felder.get("subscription_details[items][0][price]"));
    assert.deepEqual(angefragt, [PRO_NEU.id], "Preis, mit dem Stripe die Vorschau rechnet");

    assert.deepEqual(await h.sende(`${STAND}/upgrade`, { body: { prorationDate: vorschau.body.prorationDate, creditCents: vorschau.body.creditCents } }), ERLEDIGT);
    assert.equal(laufenderPreis(stripe), PRO_NEU.id);
    assert.equal((await abonnement(h)).planSlug, "business");
  });
});

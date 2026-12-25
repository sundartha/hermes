import assert from "node:assert/strict";
import { test } from "node:test";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  FREMD,
  LASTSCHRIFT,
  LAUFENDE_KOPIE,
  MASTERCARD,
  PAYPAL,
  PERIODE,
  PRO,
  STARTER,
  STARTER_MIT_STEUER,
  VISA,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  mitZweitemPosten,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, betreiberLog } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, STRIPE_ZAHLUNGSAUFRUF, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { ZAHLUNG } from "../helpers/stripe-wechsel-zahlung.js";
import { einrichtung } from "../helpers/stripe-zahlungsmittel.js";
import { NEUER_ZEITPLAN, jetztS } from "../helpers/stripe-zeitplaene.js";

const BEGINNEN = "/api/self-service/billing/payment-method";
const UEBERNEHMEN = `${BEGINNEN}/confirm`;
const STAND = "/api/self-service/billing/subscription";
const ZU_PRO = `${STAND}/upgrade`;
const ZU_STARTER = `${STAND}/downgrade`;

const antwortMit = (status, body) => ({ status, body });
const abgewiesen = (error) => antwortMit(409, { error });
const ERLEDIGT = antwortMit(200, { status: "done" });
const NICHT_GEFUNDEN = antwortMit(404, { error: "setup_not_found" });
const NICHT_VERFUEGBAR = antwortMit(502, { error: "billing_unavailable" });

const ZEHN_MINUTEN_S = 600;
const KURZ_VOR_MONATSENDE = PERIODE.ende - ZEHN_MINUTEN_S;
const WECHSELBETRAG = Object.freeze({ total: 397, amount_due: 297 });
const RABATT = Object.freeze({ id: "di_treue", object: "discount" });
const EINRICHTUNG = "seti_kunde";
const MONATSRECHNUNG = "in_monat";

const ALTE_KARTE = Object.freeze({ id: VISA.id, type: "card", last4: "4242" });
const NEUE_KARTE = Object.freeze({ id: MASTERCARD.id, type: "card", last4: "5555" });
const STARTER_AB_MONATSENDE = Object.freeze({ planSlug: "starter", at: PERIODE.ende });
const ZUM_MONATSENDE = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende, canceled_at: PERIODE.beginn });

const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business", endetAm: null });
const GEKUENDIGTES_PRO = Object.freeze({ ...PRO_KOPIE, cancelAtPeriodEnd: true, endetAm: PERIODE.ende });

const eingerichtet = (felder) => einrichtung({ customer: KUNDE.stripe, status: "succeeded", payment_method: MASTERCARD.id, ...felder });

const stripeMitAbo = (laufendes = abo(), { objekte = [], ...rest } = {}) =>
  stripeMit({
    abos: [laufendes],
    wechselBetrag: WECHSELBETRAG,
    naechsterBetrag: {
      [KUNDE.abo]: { amount_due: STARTER_MIT_STEUER },
      [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
      [NEUER_ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
    },
    objekte: [eingerichtet(), ...objekte],
    ...rest,
  });

const mitSteuer = (angaben) => ({ ...angaben, automatic_tax: { enabled: true } });
const mitAlterKarte = (angaben) => ({ ...mitSteuer(angaben), default_payment_method: VISA.id });

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: KURZ_VOR_MONATSENDE * 1000 });
const uebernehme = (h, setupIntentId = EINRICHTUNG) => h.sende(UEBERNEHMEN, { body: { setupIntentId } });
const beauftragePro = (h) => h.sende(ZU_PRO, { body: { prorationDate: jetztS() } });
const abgebucht = (stripe) => stripe.wechselrechnungen().map(({ amount_paid }) => amount_paid);

async function pruefeStand(h, { tarif = "starter", mittel, endetAm = null, wechsel = null }) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, cancelAt, scheduledChange } = body.subscription;
  assert.deepEqual(
    { mittel: body.paymentMethod, planSlug, cancelAt, scheduledChange },
    { mittel, planSlug: tarif, cancelAt: endetAm, scheduledChange: wechsel },
    "Zahlungsmittel, Tarif und Vormerkungen im Stand",
  );
}

async function monatGehtZuEnde(t, h, stripe) {
  t.mock.timers.tick(2 * ZEHN_MINUTEN_S * 1000);
  stripe.naechstePeriode();
  const ereignis = { id: "evt_neuer_monat", type: "customer.subscription.updated", created: jetztS(), data: { object: stripe.objekt(KUNDE.abo) } };
  assert.equal((await h.melde(ereignis)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

function pruefeKostenfrei(stripe) {
  assert.deepEqual(stripe.wechselrechnungen(), [], "der Wechsel des Zahlungsmittels bucht nichts ab");
  assert.deepEqual(stripe.verrechnungen, [], "der Wechsel des Zahlungsmittels verrechnet keine Teilbeträge");
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const lehntAb = async () => Response.json({ error: { type: "invalid_request_error", message: `abgelehnt ${KUNDE.stripe}` } }, { status: 400 });
const antwortGehtVerloren = async (_adresse, _optionen, antworten) => {
  await antworten();
  return meldetFehler();
};

const ZAHLUNGSMITTEL = [
  { art: "Karte", mittel: MASTERCARD, gezeigt: NEUE_KARTE },
  { art: "SEPA-Lastschrift", mittel: LASTSCHRIFT, gezeigt: { id: LASTSCHRIFT.id, type: "sepa_debit", last4: "3000" } },
  { art: "PayPal", mittel: PAYPAL, gezeigt: { id: PAYPAL.id, type: "paypal", last4: null } },
];

for (const { art, mittel, gezeigt } of ZAHLUNGSMITTEL) {
  test(`Neues Zahlungsmittel (${art}): bis zur Übernahme gilt das alte, danach zeigt der Stand das neue, auch die nächste Rechnung läuft darüber, sofort abgebucht wird nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo();
    await mitKunde({ stripe }, async (h) => {
      const { status, body } = await h.sende(BEGINNEN);
      assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
      assert.deepEqual(Object.keys(body), ["clientSecret"], "die Seite bekommt nur, was Stripe.js braucht");
      const setupIntentId = stripe.zahlungsmittelEingeben(body.clientSecret, mittel.id);
      await pruefeStand(h, { mittel: ALTE_KARTE });
      assert.deepEqual(await uebernehme(h, setupIntentId), ERLEDIGT);
      await pruefeStand(h, { mittel: gezeigt });
      await monatGehtZuEnde(t, h, stripe);
      await pruefeStand(h, { mittel: gezeigt });
      assert.deepEqual(h.mails, []);
    });
    pruefeKostenfrei(stripe);
  });
}

test("Zahlungsmittel beginnen: Stripe richtet es für den angemeldeten Kunden und für spätere Abbuchungen ein, fremde Kennungen haben keine Wirkung, die Zahlungsarten kommen aus dem Dashboard", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAbo(abo(), { objekte: [{ ...stripeKunde(), id: FREMD.kunde }] });
  const fremd = { customer: FREMD.kunde, customerId: FREMD.kunde, subscription: FREMD.abo };
  await mitKunde({ stripe }, async (h) => {
    const { status, body } = await h.sende(`${BEGINNEN}?${new URLSearchParams(fremd)}`, { body: fremd });
    assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
    const { customer, usage, automatic_payment_methods } = stripe.objekt(stripe.zahlungsmittelEingeben(body.clientSecret, MASTERCARD.id));
    assert.deepEqual({ customer, usage, automatic_payment_methods }, { customer: KUNDE.stripe, usage: "off_session", automatic_payment_methods: { enabled: true } });
  });
});

const ABOS_OHNE_VORMERKUNG = [
  { fall: "Pro", laufendes: () => abo({ preis: PRO }), kopie: PRO_KOPIE, stand: { tarif: "business" } },
  { fall: "bisher zahlte die Karte des Kunden, am Abo stand keine", laufendes: () => abo({ default_payment_method: null }), rest: { kundenkarte: VISA.id } },
  { fall: "gekündigt zum Monatsende: die Kündigung bleibt", laufendes: () => abo({ preis: PRO, ...ZUM_MONATSENDE }), kopie: GEKUENDIGTES_PRO, stand: { tarif: "business", endetAm: PERIODE.ende } },
  { fall: "am Abo hängt ein zweiter Posten: beide bleiben", laufendes: () => mitZweitemPosten(abo()) },
];

for (const { fall, laufendes, rest, kopie = LAUFENDE_KOPIE, stand } of ABOS_OHNE_VORMERKUNG) {
  test(`Neue Karte, ${fall}: sie gilt, sonst ändert sich am Abo nichts, keine Mail`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(laufendes(), rest);
    const posten = structuredClone(stripe.objekt(KUNDE.abo).items.data);
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      await pruefeStand(h, { mittel: NEUE_KARTE, ...stand });
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.objekt(KUNDE.abo).items.data, posten);
    pruefeKostenfrei(stripe);
  });
}

const vomKunden = (felder, rest) => ({ stripe: stripeMitAbo(abo({ preis: PRO, ...felder }), rest), vormerken: async (h) => assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT) });
const ausDemPortal = (phasen, laufende) => ({ stripe: stripeMitAbo(abo({ preis: PRO, schedule: ZEITPLAN }), { objekte: [zeitplan(phasen, laufende)] }), vormerken: async () => {} });

const VORGEMERKTER_STARTER = [
  { fall: "über Hermes", aufbau: () => vomKunden() },
  { fall: "über Hermes, mit laufendem Rabatt", aufbau: () => vomKunden({ discounts: [RABATT.id] }, { objekte: [RABATT] }), rabatte: [RABATT.id] },
  { fall: "über das alte Kundenportal, jede Phase nennt die alte Karte", aufbau: () => ausDemPortal([mitAlterKarte(phase(PRO, PERIODE)), mitAlterKarte(phase(STARTER, FOLGEPERIODE))]) },
  {
    fall: "über das alte Kundenportal, eine Phase ist schon vorbei",
    aufbau: () => ausDemPortal([phase(STARTER, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)].map(mitAlterKarte), 1),
  },
];

for (const { fall, aufbau, rabatte = [] } of VORGEMERKTER_STARTER) {
  test(`Starter ist vorgemerkt (${fall}), neue Karte: Starter bleibt zum selben Datum vorgemerkt, und auch die erste Starter-Rechnung läuft über die neue Karte`, async (t) => {
    haltUhrAn(t);
    const { stripe, vormerken } = aufbau();
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      await vormerken(h);
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      await pruefeStand(h, { tarif: "business", mittel: NEUE_KARTE, wechsel: STARTER_AB_MONATSENDE });
      assert.deepEqual(h.mails, []);
      await monatGehtZuEnde(t, h, stripe);
      await pruefeStand(h, { mittel: NEUE_KARTE });
    });
    const { discounts, automatic_tax } = stripe.objekt(KUNDE.abo);
    assert.deepEqual({ discounts, automatic_tax }, { discounts: rabatte, automatic_tax: { enabled: true } }, "Rabatt und Steuer im Starter-Monat");
    pruefeKostenfrei(stripe);
  });
}

test("Erster Starter-Monat nach dem Wechsel von Pro, der Zeitplan hängt noch am Abo, neue Karte: Starter läuft mit ihr weiter, auch im Monat danach", async (t) => {
  haltUhrAn(t);
  const { stripe, vormerken } = vomKunden();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    await vormerken(h);
    await monatGehtZuEnde(t, h, stripe);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await pruefeStand(h, { mittel: NEUE_KARTE });
    t.mock.timers.setTime((FOLGEPERIODE.ende + ZEHN_MINUTEN_S) * 1000);
    stripe.naechstePeriode();
    const { default_payment_method: karte, items } = stripe.objekt(KUNDE.abo);
    assert.deepEqual({ karte, preise: items.data.map(({ price }) => price.id) }, { karte: MASTERCARD.id, preise: [STARTER.id] });
  });
  pruefeKostenfrei(stripe);
});

test("Starter ist vorgemerkt, Stripe nimmt die Phasen mit der neuen Karte nicht an: 502, Starter bleibt vorgemerkt, ein neuer Klick vollendet den Wechsel der Karte", async (t) => {
  haltUhrAn(t);
  const stoerung = {};
  const { stripe, vormerken } = vomKunden({}, { stoerung });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    await vormerken(h);
    stoerung[STRIPE_AUFTRAG.ZEITPLAN_AENDERN] = lehntAb;
    assert.deepEqual(await uebernehme(h), NICHT_VERFUEGBAR, "die alte Karte würde den ersten Starter-Monat bezahlen, das darf Hermes nicht als Erfolg melden");
    const { subscription } = (await h.hole(STAND)).body;
    assert.deepEqual(subscription.scheduledChange, STARTER_AB_MONATSENDE);
    delete stoerung[STRIPE_AUFTRAG.ZEITPLAN_AENDERN];
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await monatGehtZuEnde(t, h, stripe);
    await pruefeStand(h, { mittel: NEUE_KARTE });
  });
});

const PHASENWECHSEL_WAEHREND_DER_UEBERNAHME = [
  { fall: "bevor die neue Karte am Abo steht", beimHinterlegen: async (wechsle, antworten) => (wechsle(), antworten()) },
  { fall: "nachdem die neue Karte am Abo steht", beimHinterlegen: async (wechsle, antworten) => {
    const antwort = await antworten();
    wechsle();
    return antwort;
  } },
];

for (const { fall, beimHinterlegen } of PHASENWECHSEL_WAEHREND_DER_UEBERNAHME) {
  test(`Starter ist vorgemerkt, der bezahlte Pro-Monat endet während der Übernahme der neuen Karte (${fall}): Starter gilt ab jetzt, nicht noch ein Monat Pro, und läuft mit der neuen Karte`, async (t) => {
    haltUhrAn(t);
    const stoerung = {};
    const { stripe, vormerken } = vomKunden({}, { stoerung });
    const monatEndet = () => {
      delete stoerung[STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN];
      t.mock.timers.setTime((PERIODE.ende + 1) * 1000);
      stripe.naechstePeriode();
    };
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      await vormerken(h);
      stoerung[STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN] = (_adresse, _optionen, antworten) => beimHinterlegen(monatEndet, antworten);
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      await pruefeStand(h, { mittel: NEUE_KARTE });
    });
    pruefeKostenfrei(stripe);
  });
}

test("Starter ist vorgemerkt, der Kunde hebt das während der Übernahme der neuen Karte im Stripe-Kundenportal auf: Pro läuft mit der neuen Karte weiter, Starter wird nicht wieder vorgemerkt", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN]: async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      Object.assign(stripe.objekt(ZEITPLAN), { status: "released", subscription: null });
      Object.assign(stripe.objekt(KUNDE.abo), { schedule: null });
      return antwort;
    },
  };
  const stripe = stripeMitAbo(abo({ preis: PRO, schedule: ZEITPLAN }), { stoerung, objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])] });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await pruefeStand(h, { tarif: "business", mittel: NEUE_KARTE });
  });
  assert.deepEqual(stripe.angelegteZeitplaene(), []);
});

const PRO_DANN_STARTER = [phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)].map(mitAlterKarte);
const NICHT_UMSCHREIBBAR = [
  { fall: "am Abo hängt ein zweiter Posten, der sonst verloren ginge", laufendes: mitZweitemPosten(abo({ preis: PRO, schedule: ZEITPLAN })), phasen: PRO_DANN_STARTER },
  { fall: "das Abo ist gekündigt, neue Phasen würden die Kündigung löschen", laufendes: abo({ preis: PRO, schedule: ZEITPLAN, ...ZUM_MONATSENDE }), phasen: PRO_DANN_STARTER, kopie: GEKUENDIGTES_PRO },
  { fall: "danach geht Pro weiter, nicht Starter", laufendes: abo({ preis: PRO, schedule: ZEITPLAN }), phasen: [phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)].map(mitAlterKarte) },
];

for (const { fall, laufendes, phasen, kopie = PRO_KOPIE } of NICHT_UMSCHREIBBAR) {
  test(`Ein fremder Zeitplan nennt für den nächsten Monat die alte Karte, ${fall}: 409 subscription_unclear, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(laufendes, { objekte: [zeitplan(phasen)] });
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await uebernehme(h), abgewiesen("subscription_unclear"));
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const NICHT_DIE_EIGENE = [
  { fall: "sie gehört einem anderen Kunden", objekte: [eingerichtet({ id: "seti_fremd", customer: FREMD.kunde })], kennung: "seti_fremd" },
  { fall: "sie gehört niemandem", objekte: [eingerichtet({ id: "seti_ohne_kunde", customer: null })], kennung: "seti_ohne_kunde" },
  { fall: "sie gehört einem anderen Kunden und ist noch nicht fertig", objekte: [einrichtung({ id: "seti_fremd_offen", customer: FREMD.kunde })], kennung: "seti_fremd_offen" },
  { fall: "Stripe kennt sie nicht", kennung: "seti_unbekannt" },
];

for (const { fall, objekte, kennung } of NICHT_DIE_EIGENE) {
  test(`Übernehmen einer Einrichtung, ${fall}: 404 setup_not_found, das alte Zahlungsmittel bleibt`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(abo(), { objekte });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await uebernehme(h, kennung), NICHT_GEFUNDEN);
      await pruefeStand(h, { mittel: ALTE_KARTE });
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

for (const status of ["requires_payment_method", "requires_confirmation", "requires_action", "processing", "canceled"]) {
  test(`Übernehmen, die Einrichtung ist bei Stripe noch nicht gelungen (${status}): 409 setup_incomplete, das alte Zahlungsmittel bleibt`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(abo(), { objekte: [eingerichtet({ id: "seti_offen", status })] });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await uebernehme(h, "seti_offen"), abgewiesen("setup_incomplete"));
      await pruefeStand(h, { mittel: ALTE_KARTE });
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

test("Zweimal übernehmen, gleichzeitig und danach noch einmal: jede Antwort meldet Erfolg, die neue Karte gilt, keine Abbuchung", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAbo();
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await Promise.all([uebernehme(h), uebernehme(h)]), [ERLEDIGT, ERLEDIGT]);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await pruefeStand(h, { mittel: NEUE_KARTE });
    assert.deepEqual(h.mails, []);
  });
  pruefeKostenfrei(stripe);
});

for (const [fall, stoerung] of [
  ["Stripe storniert sie", undefined],
  ["Stripe storniert sie, aber die Antwort geht verloren", { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: antwortGehtVerloren }],
]) {
  test(`Der Wechsel zu Pro wartet auf die Bankfreigabe, neue Karte (${fall}): die Wechselrechnung ist storniert, die neue Karte bezahlt sie nicht, Starter läuft weiter`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(abo(), { zahlungen: [ZAHLUNG.FREIGABE], stoerung });
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await beauftragePro(h)).body.status, "requires_action");
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      await pruefeStand(h, { mittel: NEUE_KARTE });
    });
    assert.deepEqual(stripe.wechselrechnungen().map(({ status, amount_paid }) => ({ status, amount_paid })), [{ status: "void", amount_paid: 0 }]);
  });
}

for (const zahlung of [ZAHLUNG.LAEUFT, ZAHLUNG.ABO_HINKT_NACH]) {
  test(`Der Wechsel zu Pro wird schon mit der alten Karte bezahlt (${zahlung}), neue Karte: sie ist hinterlegt, Pro kommt, es bleibt bei einer Zahlung`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(abo(), { zahlungen: [zahlung] });
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await beauftragePro(h)).body.status, "processing");
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      await pruefeStand(h, { mittel: NEUE_KARTE });
      stripe.zahlungAbschliessen();
      await pruefeStand(h, { tarif: "business", mittel: NEUE_KARTE });
    });
    assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
  });
}

for (const zahlung of [ZAHLUNG.FREIGABE, ZAHLUNG.ABGELEHNT]) {
  test(`Die Rechnung für den Wechsel zu Pro ist offen (${zahlung}) und lässt sich nicht stornieren, neue Karte: 502, das alte Zahlungsmittel bleibt, sonst könnte die neue Karte sie bezahlen`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(abo(), { zahlungen: [zahlung], stoerung: { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: lehntAb } });
    await mitKunde({ stripe }, async (h) => {
      await beauftragePro(h);
      assert.deepEqual(await uebernehme(h), NICHT_VERFUEGBAR);
      await pruefeStand(h, { mittel: ALTE_KARTE });
    });
    assert.deepEqual(abgebucht(stripe), [0]);
  });
}

for (const status of ["past_due", "unpaid"]) {
  test(`Zahlung offen (${status}), neue Karte: sie ist hinterlegt, und die geschuldete Monatsrechnung wird nicht storniert`, async (t) => {
    haltUhrAn(t);
    const offene = rechnung({ id: MONATSRECHNUNG, status: "open" });
    const stripe = stripeMitAbo(abo({ status, latest_invoice: MONATSRECHNUNG }), { rechnungen: [offene] });
    await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, zustand: "zahlung_offen" } }, async (h) => {
      await h.sende(UEBERNEHMEN, { body: { setupIntentId: EINRICHTUNG, announcedCents: STARTER_MIT_STEUER } });
      await pruefeStand(h, { mittel: NEUE_KARTE });
    });
    assert.notEqual(stripe.objekt(MONATSRECHNUNG).status, "void");
  });
}

const SCHRITTE = [
  { schritt: "Beginnen", sende: (h, optionen) => h.sende(BEGINNEN, optionen) },
  { schritt: "Übernehmen", sende: (h, optionen) => h.sende(UEBERNEHMEN, { body: { setupIntentId: EINRICHTUNG }, ...optionen }) },
];
const GESPERRT = { kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } };
const OHNE_ABO = [
  { fall: "nie bei Stripe gewesen", abos: [], kunde: { ...GESPERRT, kundeBeiStripe: false }, error: "no_customer" },
  { fall: "kein Abo", abos: [], kunde: GESPERRT, error: "no_subscription" },
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })], error: "subscription_unclear" },
];

for (const { schritt, sende } of SCHRITTE) {
  for (const { fall, abos, kunde, error } of OHNE_ABO) {
    test(`Zahlungsmittel ändern, ${schritt}, ${fall}: 409 ${error}, bei Stripe ändert sich nichts`, async (t) => {
      haltUhrAn(t);
      const stripe = stripeMitAbo(undefined, { abos });
      await mitKunde({ stripe, ...kunde }, async (h) => {
        assert.deepEqual(await sende(h), abgewiesen(error));
      });
      assert.deepEqual(stripe.schreibzugriffe(), []);
    });
  }

  test(`Zahlungsmittel ändern, ${schritt} ohne Anmeldung: 401 und kein Stripe-Aufruf`, async () => {
    const stripe = stripeMitAbo();
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await sende(h, { angemeldet: false })).status, 401);
    });
    assert.deepEqual(stripe.aufrufe, []);
  });
}

for (const body of [{}, { setupIntentId: "" }, { setupIntentId: 7 }]) {
  test(`Übernehmen ohne brauchbare Kennung (${JSON.stringify(body)}): 400, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo();
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await h.sende(UEBERNEHMEN, { body })).status, 400);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const [BEGINN, UEBERNAHME] = SCHRITTE;
const AUSFAELLE = [
  { ...BEGINN, aufruf: STRIPE_AUFRUF.ABO_LISTE },
  { ...BEGINN, aufruf: STRIPE_AUFTRAG.EINRICHTUNG_ANLEGEN },
  { ...UEBERNAHME, aufruf: STRIPE_AUFRUF.ABO_LISTE },
  { ...UEBERNAHME, aufruf: STRIPE_AUFRUF.ABO },
  { ...UEBERNAHME, aufruf: STRIPE_ZAHLUNGSAUFRUF.EINRICHTUNG },
  { ...UEBERNAHME, aufruf: STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN },
];

for (const { schritt, sende, aufruf } of AUSFAELLE) {
  const nachAusfall = async (t, ausfall, ausloesen) => {
    haltUhrAn(t);
    const stoerung = { [aufruf]: ausfall };
    await mitKunde({ stripe: stripeMitAbo(abo(), { stoerung }) }, async (h) => {
      await ausloesen(async () => assert.deepEqual(await sende(h), NICHT_VERFUEGBAR));
      delete stoerung[aufruf];
      await pruefeStand(h, { mittel: ALTE_KARTE });
    });
  };

  test(`Zahlungsmittel ändern, ${schritt}, Stripe meldet einen Fehler (${aufruf}): 502 ohne Rohantwort, das alte Zahlungsmittel bleibt`, (t) => nachAusfall(t, meldetFehler, (lauf) => lauf()));

  test(`Zahlungsmittel ändern, ${schritt}, Stripe antwortet nicht (${aufruf}): 502 nach der Frist, das alte Zahlungsmittel bleibt`, (t) => nachAusfall(t, antwortetNie, mitKurzerFrist));
}

const ERGEBNISSE = [
  { ergebnis: "done", kennung: EINRICHTUNG },
  { ergebnis: "setup_not_found", kennung: "seti_unbekannt" },
  { ergebnis: "billing_unavailable", kennung: EINRICHTUNG, stoerung: { [STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN]: meldetFehler } },
];

for (const { ergebnis, kennung, stoerung } of ERGEBNISSE) {
  test(`Übernehmen mit Ergebnis ${ergebnis}: das Protokoll nennt genau einmal Auftrag, Kunde und Ergebnis, aber nicht die Kennung der Einrichtung`, async (t) => {
    haltUhrAn(t);
    await mitKunde({ stripe: stripeMitAbo(abo(), { stoerung }) }, async (h) => {
      await uebernehme(h, kennung);
      const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
      assert.equal(eintraege.length, 1, `ein Eintrag mit outcome=, Protokoll: ${JSON.stringify(h.protokoll)}`);
      assert.match(eintraege[0], new RegExp(`\\boutcome=${ergebnis}\\b`));
      assert.match(eintraege[0], new RegExp(`\\btenant=${KUNDE.tenant}(\\s|$)`));
      assert.match(eintraege[0], /payment.?method/i, "der Eintrag nennt den Auftrag");
      assert.ok(!h.protokoll.join("\n").includes(kennung), `Protokoll: ${JSON.stringify(h.protokoll)}`);
    });
  });
}

test("Beginnen und Übernehmen: das clientSecret steht weder im Protokoll noch im Log", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitAbo();
  await mitKunde({ stripe }, async (h) => {
    const { clientSecret } = (await h.sende(BEGINNEN)).body;
    assert.ok(clientSecret, "die Seite bekommt das clientSecret");
    await uebernehme(h, stripe.zahlungsmittelEingeben(clientSecret, MASTERCARD.id));
    assert.ok(![...h.protokoll, ...log.zeilen].join("\n").includes(clientSecret));
  });
});

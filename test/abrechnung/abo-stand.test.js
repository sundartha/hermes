import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL, STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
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
  PRO_MIT_STEUER,
  STARTER,
  STARTER_MIT_STEUER,
  VISA,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, phase } from "../helpers/stripe-mit-gedaechtnis.js";

const STAND = "/api/self-service/billing/subscription";
const RECHNUNG_ANGEZEIGT = Object.freeze({
  createdAt: PERIODE.beginn,
  amountCents: STARTER_MIT_STEUER,
  currency: "eur",
  status: "paid",
  pdfUrl: "https://pay.stripe.test/in_bezahlt/pdf",
  dueCents: null,
});

async function standBei(stripe, optionen = {}) {
  let antwort;
  await mitKunde({ stripe, ...optionen }, async ({ hole }) => {
    antwort = await hole(STAND);
  });
  return antwort;
}

async function gelesenerStand(stripe, optionen) {
  const { status, body } = await standBei(stripe, optionen);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  return body;
}

test("Laufendes Starter-Abo: Tarif, Preis, nächste Abbuchung, Karte und Rechnungen kommen von Stripe, geändert wird nichts", async () => {
  const mitGuthabenBezahlt = rechnung({ id: "in_guthaben", created: VORPERIODE, amount_due: 0, invoice_pdf: "https://pay.stripe.test/in_guthaben/pdf" });
  const stripe = stripeMit({ abos: [abo()], rechnungen: [rechnung(), mitGuthabenBezahlt] });

  assert.deepEqual(await gelesenerStand(stripe), {
    subscription: {
      planSlug: "starter",
      zustand: "aktiv",
      priceCents: 499,
      currency: "eur",
      currentPeriodEnd: PERIODE.ende,
      cancelAt: null,
      scheduledChange: null,
      nextCharge: { amountCents: STARTER_MIT_STEUER, currency: "eur", at: PERIODE.ende },
    },
    paymentMethod: { id: "pm_visa", type: "card", last4: "4242" },
    invoices: [
      RECHNUNG_ANGEZEIGT,
      { ...RECHNUNG_ANGEZEIGT, createdAt: VORPERIODE, pdfUrl: "https://pay.stripe.test/in_guthaben/pdf" },
    ],
    publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  });
  const schreibend = stripe.aufrufe.filter(({ methode, name }) => methode !== "GET" && name !== STRIPE_AUFRUF.VORSCHAU);
  assert.deepEqual(schreibend, [], "Ansehen ändert bei Stripe nichts");
});

for (const { fall, veroeffentlichbarerSchluessel, erwartet } of [
  { fall: "ist eingestellt", veroeffentlichbarerSchluessel: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH, erwartet: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH },
  { fall: "fehlt", veroeffentlichbarerSchluessel: "", erwartet: null },
]) {
  test(`Der veröffentlichbare Schlüssel für Stripe.js ${fall}: der Stand nennt ${erwartet ? "ihn" : "null und kommt trotzdem"}, den geheimen Schlüssel nie`, async () => {
    const stand = await gelesenerStand(stripeMit({ abos: [abo()] }), { veroeffentlichbarerSchluessel });
    assert.equal(stand.publishableKey, erwartet);
    assert.equal(stand.subscription.planSlug, "starter");
    assert.ok(!JSON.stringify(stand).includes(STRIPE_GRUNDUMGEBUNG_SCHLUESSEL), "der geheime Schlüssel steht in der Antwort");
  });
}

test("Rechnungen: Entwürfe und stornierte fehlen, bezahlte, offene und uneinbringliche stehen in der Liste", async () => {
  const rechnungen = ["draft", "open", "paid", "uncollectible", "void"].map((status) => rechnung({ id: `in_${status}`, status }));
  const { invoices } = await gelesenerStand(stripeMit({ abos: [abo()], rechnungen }));
  assert.deepEqual(invoices.map(({ status }) => status), ["open", "paid", "uncollectible"]);
});

const ENDENDE_ABOS = [
  { fall: "Kündigung zum Periodenende", felder: { cancel_at_period_end: true, cancel_at: PERIODE.ende } },
  { fall: "Kündigung zum Periodenende ohne eigenes Datum", felder: { cancel_at_period_end: true } },
  { fall: "festes Enddatum am Periodenende", felder: { cancel_at: PERIODE.ende } },
];

for (const { fall, felder } of ENDENDE_ABOS) {
  test(`${fall}: der Stand nennt das Ende des bezahlten Monats und keine weitere Abbuchung`, async () => {
    const { subscription } = await gelesenerStand(stripeMit({ abos: [abo(felder)], naechsterBetrag: {} }));
    assert.equal(subscription.cancelAt, PERIODE.ende);
    assert.equal(subscription.nextCharge, null, "nach dem Ende wird nichts mehr abgebucht");
    assert.equal(subscription.zustand, "aktiv", "bis dahin läuft das Abo");
  });
}

test("Festes Enddatum erst nach dem nächsten Monat: die nächste Abbuchung steht trotzdem im Stand", async () => {
  const { subscription } = await gelesenerStand(stripeMit({ abos: [abo({ cancel_at: FOLGEPERIODE.ende })] }));
  assert.equal(subscription.cancelAt, FOLGEPERIODE.ende);
  assert.deepEqual(subscription.nextCharge, { amountCents: STARTER_MIT_STEUER, currency: "eur", at: PERIODE.ende });
});

test("Vorgemerkter Wechsel zu Starter: Pro gilt weiter, der Stand nennt Starter mit Datum und den Starter-Betrag", async () => {
  const stripe = stripeMit({
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
    naechsterBetrag: { [KUNDE.abo]: { amount_due: PRO_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
  });
  const { subscription } = await gelesenerStand(stripe);
  assert.equal(subscription.planSlug, "business");
  assert.equal(subscription.priceCents, 999);
  assert.deepEqual(subscription.scheduledChange, { planSlug: "starter", at: PERIODE.ende });
  assert.deepEqual(subscription.nextCharge, { amountCents: STARTER_MIT_STEUER, currency: "eur", at: PERIODE.ende });
});

const OHNE_KUENFTIGEN_WECHSEL = [
  {
    fall: "Wechsel zu Starter schon vollzogen, Zeitplan hängt noch am Abo",
    preis: STARTER,
    plan: zeitplan([phase(PRO, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(STARTER, PERIODE)], 1),
  },
  { fall: "nächste Phase behält den Tarif", preis: PRO, plan: zeitplan([phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)]) },
];

for (const { fall, preis, plan } of OHNE_KUENFTIGEN_WECHSEL) {
  test(`${fall}: der Stand kündigt keinen Tarifwechsel an`, async () => {
    const stripe = stripeMit({
      abos: [abo({ preis, schedule: ZEITPLAN })],
      objekte: [plan],
      naechsterBetrag: { [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
    });
    const { subscription } = await gelesenerStand(stripe);
    assert.equal(subscription.scheduledChange, null);
  });
}

test("Zahlung offen: der Stand kommt mit zahlung_offen und der offenen Rechnung, ohne nächste Abbuchung", async () => {
  const offen = rechnung({ id: "in_offen", status: "open", invoice_pdf: "https://pay.stripe.test/in_offen/pdf" });
  const { subscription, invoices } = await gelesenerStand(stripeMit({ abos: [abo({ status: "past_due" })], rechnungen: [offen] }));
  assert.equal(subscription.zustand, "zahlung_offen");
  assert.equal(subscription.planSlug, "starter");
  assert.equal(subscription.nextCharge, null, "den fälligen Betrag zeigt die offene Rechnung");
  assert.deepEqual(invoices, [{ ...RECHNUNG_ANGEZEIGT, status: "open", pdfUrl: "https://pay.stripe.test/in_offen/pdf", dueCents: STARTER_MIT_STEUER }]);
});

test("Zahlung offen, ein Teil der Rechnung ist schon bezahlt: dueCents nennt nur den Rest, denn nur den bucht Stripe noch ab", async () => {
  const REST = 394;
  const teilweise = rechnung({ status: "open", amount_paid: STARTER_MIT_STEUER - REST, amount_remaining: REST });
  const { invoices } = await gelesenerStand(stripeMit({ abos: [abo({ status: "past_due" })], rechnungen: [teilweise] }));
  assert.deepEqual(invoices.map(({ amountCents, dueCents }) => ({ amountCents, dueCents })), [{ amountCents: STARTER_MIT_STEUER, dueCents: REST }]);
});

const vomAbo = (subscription) => ({ type: "subscription_details", subscription_details: { subscription } });
const NICHT_FAELLIG = [
  { fall: "die Rechnung gehört zu einem früheren Abo", abo: { status: "past_due" }, rechnung: { status: "open", parent: vomAbo("sub_frueher") } },
  { fall: "die Rechnung gehört zu keinem Abo", abo: { status: "past_due" }, rechnung: { status: "open", parent: null } },
  { fall: "die Rechnung gilt als uneinbringlich", abo: { status: "past_due" }, rechnung: { status: "uncollectible" } },
  { fall: "das Abo ist aktiv, die Lastschrift ist noch unterwegs", abo: { status: "active" }, rechnung: { status: "open" } },
  {
    fall: "es ist die Rechnung eines unbezahlten Wechsels zu Pro, die ein neues Zahlungsmittel storniert",
    abo: { status: "past_due", latest_invoice: "in_wechsel", pending_update: { expires_at: FOLGEPERIODE.beginn } },
    rechnung: { id: "in_wechsel", status: "open" },
  },
];

for (const { fall, abo: felder, rechnung: angaben } of NICHT_FAELLIG) {
  test(`Unbezahlte Rechnung, aber ${fall}: sie steht in der Liste ohne dueCents, denn ein neues Zahlungsmittel bezahlt sie nicht`, async () => {
    const { invoices } = await gelesenerStand(stripeMit({ abos: [abo(felder)], rechnungen: [rechnung(angaben)] }));
    assert.deepEqual(invoices.map(({ status, dueCents }) => ({ status, dueCents })), [{ status: angaben.status, dueCents: null }]);
  });
}

const ZAHLUNGSMITTEL = [
  { fall: "Karte am Abo geht vor Karte am Kunden", amAbo: VISA.id, amKunden: MASTERCARD.id, erwartet: { id: "pm_visa", type: "card", last4: "4242" } },
  { fall: "ohne Karte am Abo gilt die des Kunden", amAbo: null, amKunden: MASTERCARD.id, erwartet: { id: "pm_mastercard", type: "card", last4: "5555" } },
  { fall: "Lastschrift", amAbo: LASTSCHRIFT.id, erwartet: { id: "pm_sepa", type: "sepa_debit", last4: "3000" } },
  { fall: "PayPal hat keine letzten vier Stellen", amAbo: PAYPAL.id, erwartet: { id: "pm_paypal", type: "paypal", last4: null } },
  { fall: "keines hinterlegt", amAbo: null, erwartet: null },
];

for (const { fall, amAbo, amKunden, erwartet } of ZAHLUNGSMITTEL) {
  test(`Zahlungsmittel im Stand, ${fall}`, async () => {
    const stripe = stripeMit({ abos: [abo({ default_payment_method: amAbo })], kundenkarte: amKunden });
    assert.deepEqual((await gelesenerStand(stripe)).paymentMethod, erwartet);
  });
}

test("Fremde Kennungen in der Anfrage haben keine Wirkung: gleiche Antwort, Stripe wird nur nach dem eigenen Kunden gefragt", async () => {
  const stripe = stripeMit({
    abos: [abo(), abo({ id: FREMD.abo, customer: FREMD.kunde, preis: PRO })],
    rechnungen: [rechnung(), rechnung({ id: FREMD.rechnung, customer: FREMD.kunde, total: PRO_MIT_STEUER })],
    objekte: [{ ...stripeKunde(MASTERCARD.id), id: FREMD.kunde }],
  });
  const fremdeAngaben = new URLSearchParams({
    customer: FREMD.kunde,
    customerId: FREMD.kunde,
    subscription: FREMD.abo,
    subscriptionId: FREMD.abo,
    invoice: FREMD.rechnung,
  });
  await mitKunde({ stripe }, async ({ hole }) => {
    const ohne = await hole(STAND);
    assert.equal(ohne.status, 200, "der Kunde bekommt seinen Stand");
    assert.deepEqual(await hole(`${STAND}?${fremdeAngaben}`), ohne);
  });
  const gefragt = stripe.aufrufe.map(({ pfad, felder }) => `${pfad}?${felder}`);
  assert.deepEqual(gefragt.filter((aufruf) => aufruf.includes("fremd")), []);
  const kunden = stripe.aufrufe.flatMap(({ felder }) => felder.getAll("customer"));
  assert.deepEqual([...new Set(kunden)], [KUNDE.stripe]);
});

test("Noch nie gekauft, kein Stripe-Kunde: leerer Stand ohne Stripe-Aufruf", async () => {
  const stripe = stripeMit({});
  const stand = await gelesenerStand(stripe, { kundeBeiStripe: false, kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } });
  assert.deepEqual(stand, { subscription: null, paymentMethod: null, invoices: [], publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH });
  assert.equal(stripe.aufrufe.length, 0);
});

const beendet = (felder) => abo({ status: "canceled", ended_at: PERIODE.beginn, ...felder });
const OHNE_LAUFENDES_ABO = [
  { fall: "Kauf abgebrochen, Stripe kennt kein Abo", abos: [], kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } },
  { fall: "erste Zahlung nie abgeschlossen", abos: [abo({ status: "incomplete" })], kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } },
  {
    fall: "Abo beendet, alte Rechnungen bleiben sichtbar",
    abos: [beendet()],
    rechnungen: [rechnung()],
    kontoStatus: "suspended",
    kopie: { ...LAUFENDE_KOPIE, zustand: "beendet" },
    erwartet: [RECHNUNG_ANGEZEIGT],
  },
  {
    fall: "Abo beendet, unsere Kopie nennt ein anderes Abo",
    abos: [beendet(), beendet({ id: "sub_frueher" })],
    rechnungen: [rechnung()],
    kontoStatus: "suspended",
    kopie: { ...LAUFENDE_KOPIE, subscriptionId: "sub_unbekannt", zustand: "beendet" },
    erwartet: [RECHNUNG_ANGEZEIGT],
  },
];

for (const { fall, abos, rechnungen, kontoStatus, kopie, erwartet = [] } of OHNE_LAUFENDES_ABO) {
  test(`Kein laufendes Abo, ${fall}: 200 mit subscription null`, async () => {
    const stand = await gelesenerStand(stripeMit({ abos, rechnungen, kundenkarte: MASTERCARD.id }), { kontoStatus, kopie });
    assert.deepEqual(stand, { subscription: null, paymentMethod: null, invoices: erwartet, publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH });
  });
}

test("Laufendes Abo neben beendetem und nie bezahltem: der Stand zeigt das laufende", async () => {
  const abos = [abo({ id: "sub_nie_bezahlt", status: "incomplete", preis: PRO }), abo(), beendet({ id: "sub_frueher", preis: PRO })];
  const { subscription } = await gelesenerStand(stripeMit({ abos }));
  assert.equal(subscription.planSlug, "starter");
  assert.equal(subscription.zustand, "aktiv");
});

const UNBEKANNTER_PREIS = Object.freeze({ ...STARTER, id: "price_unbekannt" });
const NICHT_EINDEUTIG = [
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })] },
  { fall: "Preis gehört zu keinem Tarif", abos: [abo({ preis: UNBEKANNTER_PREIS })] },
  { fall: "Stripe nennt für das Abo keinen Status", abos: [abo({ status: undefined })] },
  {
    fall: "vorgemerkter Wechsel zu einem Preis, der zu keinem Tarif gehört",
    abos: [abo({ schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(STARTER, PERIODE), phase(UNBEKANNTER_PREIS, FOLGEPERIODE)])],
  },
];

for (const { fall, abos, objekte } of NICHT_EINDEUTIG) {
  test(`${fall}: 409 subscription_unclear statt eines geratenen Stands`, async () => {
    assert.deepEqual(await standBei(stripeMit({ abos, objekte })), { status: 409, body: { error: "subscription_unclear" } });
  });
}

const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const antwortetUnlesbar = async () => new Response("<html>kein json</html>");
const antwortetOhneListe = async () => Response.json({ object: "list", has_more: false });

async function brichtMittenInDerAntwortAb() {
  const anfang = new TextEncoder().encode('{"object":"list","has_more":false,"data":[');
  const inhalt = new ReadableStream({
    start: (strom) => strom.enqueue(anfang),
    pull: (strom) => strom.error(new TypeError("terminated")),
  }, { highWaterMark: 0 });
  return new Response(inhalt, { headers: { "content-type": "application/json" } });
}

for (const aufruf of Object.values(STRIPE_AUFRUF)) {
  test(`Stripe meldet einen Fehler (${aufruf}): 502 billing_unavailable ohne Rohantwort`, async () => {
    const stripe = stripeMit({ abos: [abo()], stoerung: { [aufruf]: meldetFehler } });
    assert.deepEqual(await standBei(stripe), NICHT_VERFUEGBAR);
  });

  test(`Stripe antwortet nicht (${aufruf}): 502 billing_unavailable nach der Frist`, async () => {
    const stripe = stripeMit({ abos: [abo()], stoerung: { [aufruf]: antwortetNie } });
    await mitKunde({ stripe }, async ({ hole }) => {
      await mitKurzerFrist(async () => {
        assert.deepEqual(await hole(STAND), NICHT_VERFUEGBAR);
      });
    });
  });
}

const LISTEN = [STRIPE_AUFRUF.ABO_LISTE, STRIPE_AUFRUF.RECHNUNGEN];
const KAPUTTE_ANTWORTEN = [
  { fall: "Stripe antwortet unlesbar", antwort: antwortetUnlesbar, aufrufe: Object.values(STRIPE_AUFRUF) },
  { fall: "Verbindung bricht mitten in der Antwort ab", antwort: brichtMittenInDerAntwortAb, aufrufe: Object.values(STRIPE_AUFRUF) },
  { fall: "Stripe antwortet ohne die Liste", antwort: antwortetOhneListe, aufrufe: LISTEN },
];

for (const { fall, antwort, aufrufe } of KAPUTTE_ANTWORTEN) {
  for (const aufruf of aufrufe) {
    test(`${fall} (${aufruf}): 502 statt eines lückenhaften Stands`, async () => {
      const stripe = stripeMit({ abos: [abo()], stoerung: { [aufruf]: antwort } });
      assert.deepEqual(await standBei(stripe), NICHT_VERFUEGBAR);
    });
  }
}

test("Ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeMit({ abos: [abo()] });
  await mitKunde({ stripe }, async ({ hole }) => {
    assert.equal((await hole(STAND, {})).status, 401);
  });
  assert.equal(stripe.aufrufe.length, 0);
});

test("Stripe nennt beim Zahlungsmittel keine Art: 502 statt eines lückenhaften Stands", async () => {
  const ohneArt = { id: "pm_ohne_art", object: "payment_method" };
  const stripeMitZahlungsmittel = (mittel) => stripeMit({ abos: [abo({ default_payment_method: mittel.id })], objekte: [mittel] });

  const { paymentMethod } = await gelesenerStand(stripeMitZahlungsmittel({ ...ohneArt, type: "link" }));
  assert.deepEqual(paymentMethod, { id: "pm_ohne_art", type: "link", last4: null }, "mit Art kommt der Stand, nur die Art macht den Unterschied");

  assert.deepEqual(await standBei(stripeMitZahlungsmittel(ohneArt)), NICHT_VERFUEGBAR);
});

const GEMESSENE_AUFRUFE = [
  { aufruf: STRIPE_AUFRUF.ABO, vorgang: "abo-stand-lesen" },
  { aufruf: STRIPE_AUFRUF.RECHNUNGEN, vorgang: "rechnungen-lesen" },
  { aufruf: STRIPE_AUFRUF.VORSCHAU, vorgang: "rechnung-vorschau" },
];

const gezaehlteAufrufe = (stripe, vorgang) =>
  mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await standBei(stripe);
    await telemetrie.spuele();
    return zaehlerPunkte(exporte).filter((punkt) => punkt.vorgang === vorgang);
  });

for (const { aufruf, vorgang } of GEMESSENE_AUFRUFE) {
  for (const { ergebnis, stoerung } of [{ ergebnis: "ok" }, { ergebnis: "fehler", stoerung: { [aufruf]: meldetFehler } }]) {
    test(`Messwerte: der Stripe-Aufruf „${aufruf}“ zählt einmal als ${vorgang} mit Ergebnis ${ergebnis}`, async () => {
      const punkte = await gezaehlteAufrufe(stripeMit({ abos: [abo()], stoerung }), vorgang);
      assert.deepEqual(punkte, [{ anbieter: "stripe", vorgang, ergebnis, wert: 1 }]);
    });
  }
}

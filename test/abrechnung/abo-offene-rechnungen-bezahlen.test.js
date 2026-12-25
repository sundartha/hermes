import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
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
  STARTER,
  STARTER_MIT_STEUER,
  VISA,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, betreiberLog, pruefeEineZeile } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, STRIPE_ZAHLUNGSAUFRUF, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { mitGescheiterterZahlung } from "../helpers/stripe-offene-rechnungen.js";
import { ZAHLUNG } from "../helpers/stripe-wechsel-zahlung.js";
import { einrichtung } from "../helpers/stripe-zahlungsmittel.js";

const UEBERNEHMEN = "/api/self-service/billing/payment-method/confirm";
const STAND = "/api/self-service/billing/subscription";
const UEBERSICHT = "/api/self-service/state";
const EINRICHTUNG = "seti_kunde";
const JETZT = 1782907200;
const ZAHLUNGSFRIST_MS = 30_000;

const antwortMit = (status, body) => ({ status, body });
const ERLEDIGT = antwortMit(200, { status: "done" });
const LAEUFT_NOCH = antwortMit(200, { status: "processing" });
const ABGELEHNT = antwortMit(402, { error: "payment_failed" });
const NICHT_VERFUEGBAR = antwortMit(502, { error: "billing_unavailable" });
const NICHT_ANGEKUENDIGT = antwortMit(409, { error: "amount_not_announced" });

const EINE_RECHNUNG = STARTER_MIT_STEUER;
const BEIDE_RECHNUNGEN = 2 * STARTER_MIT_STEUER;

const AKTUELLE = "in_aktuell";
const AELTERE = "in_aelter";
const AKTUELLE_RECHNUNG = Object.freeze({ id: AKTUELLE, created: PERIODE.beginn });
const AELTERE_RECHNUNG = Object.freeze({ id: AELTERE, created: VORPERIODE });
const ALTE_KARTE = Object.freeze({ id: VISA.id, type: "card", last4: "4242" });
const NEUE_KARTE = Object.freeze({ id: MASTERCARD.id, type: "card", last4: "5555" });
const OFFENE_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, zustand: "zahlung_offen" });

function stripeMitSchulden({ offene = [AKTUELLE_RECHNUNG], felder, rechnungen = [], objekte = [], mittel = MASTERCARD, ...rest } = {}) {
  const forderungen = offene.map((angaben) => mitGescheiterterZahlung(rechnung(angaben)));
  return stripeMit({
    abos: [abo({ status: "past_due", latest_invoice: AKTUELLE, ...felder })],
    rechnungen: [...forderungen.map((forderung) => forderung.rechnung), ...rechnungen],
    objekte: [
      einrichtung({ customer: KUNDE.stripe, status: "succeeded", payment_method: mittel.id }),
      ...forderungen.map(({ zahlung }) => zahlung),
      ...objekte,
    ],
    naechsterBetrag: { [KUNDE.abo]: { amount_due: STARTER_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
    ...rest,
  });
}

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: JETZT * 1000 });
const uebernehme = (h, announcedCents = EINE_RECHNUNG) => h.sende(UEBERNEHMEN, { body: { setupIntentId: EINRICHTUNG, announcedCents } });
const mitSchulden = (stripe, lauf) => mitKunde({ stripe, kopie: OFFENE_KOPIE }, lauf);
const mitNeuerKarte = (...kennungen) => kennungen.map((kennung) => ({ rechnung: kennung, mittel: MASTERCARD.id }));

async function pruefeKunde(h, { zustand, mittel = NEUE_KARTE }) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  assert.deepEqual({ zustand: body.subscription.zustand, mittel: body.paymentMethod }, { zustand, mittel }, "Zustand und Zahlungsmittel im Stand");
  const { subscription } = (await h.hole(UEBERSICHT)).body;
  assert.equal(subscription.zustand, zustand, "Zustand in der Übersicht");
  return body;
}

const istAktiv = (h, angaben) => pruefeKunde(h, { zustand: "aktiv", ...angaben });
const zahlungBleibtOffen = (h, angaben) => pruefeKunde(h, { zustand: "zahlung_offen", ...angaben });

async function verlangtFreigabe(h, stripe, { kennung, angekuendigt }) {
  const { status, body } = await uebernehme(h, angekuendigt);
  const { client_secret: clientSecret } = stripe.objekt(`pi_${kennung}`);
  assert.deepEqual({ status, body }, antwortMit(200, { status: "requires_action", clientSecret }), "die Seite bekommt, was Stripe.js für die Freigabe braucht");
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });

const NEUE_ZAHLUNGSMITTEL = [
  { art: "Karte", mittel: MASTERCARD, gezeigt: NEUE_KARTE },
  { art: "SEPA-Lastschrift", mittel: LASTSCHRIFT, gezeigt: { id: LASTSCHRIFT.id, type: "sepa_debit", last4: "3000" } },
  { art: "PayPal", mittel: PAYPAL, gezeigt: { id: PAYPAL.id, type: "paypal", last4: null } },
];

for (const status of ["past_due", "unpaid"]) {
  for (const { art, mittel, gezeigt } of NEUE_ZAHLUNGSMITTEL) {
    test(`Zahlung offen (${status}), neues Zahlungsmittel (${art}): die offene Rechnung ist sofort damit bezahlt, der Kunde ist wieder aktiv`, async (t) => {
      haltUhrAn(t);
      const stripe = stripeMitSchulden({ felder: { status }, mittel });
      await mitSchulden(stripe, async (h) => {
        assert.deepEqual(await uebernehme(h), ERLEDIGT);
        const { invoices } = await istAktiv(h, { mittel: gezeigt });
        assert.deepEqual(invoices.map((eintrag) => eintrag.status), ["paid"], "Rechnungen im Stand");
      });
      assert.deepEqual(stripe.eingezogen(), [{ rechnung: AKTUELLE, mittel: mittel.id }]);
    });
  }
}

test("Zwei Rechnungen sind offen, neue Karte: beide sind bezahlt, die ältere zuerst, der Kunde ist wieder aktiv", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG] });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h, BEIDE_RECHNUNGEN), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AELTERE, AKTUELLE));
});

const VORMERKUNGEN = [
  { fall: "gekündigt zum Monatsende", felder: { cancel_at_period_end: true, cancel_at: PERIODE.ende }, erwartet: { planSlug: "business", cancelAt: PERIODE.ende, scheduledChange: null } },
  {
    fall: "Starter ist vorgemerkt",
    felder: { schedule: ZEITPLAN },
    objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
    erwartet: { planSlug: "business", cancelAt: null, scheduledChange: { planSlug: "starter", at: PERIODE.ende } },
  },
];

for (const { fall, felder, objekte, erwartet } of VORMERKUNGEN) {
  test(`Pro, Zahlung offen, ${fall}, neue Karte: die Rechnung ist bezahlt, die Vormerkung bleibt`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitSchulden({ felder: { ...abo({ preis: PRO }), status: "past_due", latest_invoice: AKTUELLE, ...felder }, objekte });
    const kopie = { ...OFFENE_KOPIE, planSlug: "business", cancelAtPeriodEnd: erwartet.cancelAt !== null, endetAm: erwartet.cancelAt };
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
      const { planSlug, cancelAt, scheduledChange } = (await istAktiv(h)).subscription;
      assert.deepEqual({ planSlug, cancelAt, scheduledChange }, erwartet);
    });
    assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
  });
}

test("Zahlung offen, die neue Karte wird abgelehnt: 402, die Rechnung bleibt offen, die Karte hinterlegt, nach dem Aufladen bezahlt derselbe Auftrag die Rechnung", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ einzuege: [ZAHLUNG.ABGELEHNT, ZAHLUNG.GELINGT] });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h), ABGELEHNT);
    const { invoices } = await zahlungBleibtOffen(h);
    assert.deepEqual(invoices.map(({ status }) => status), ["open"], "die geschuldete Rechnung ist nicht storniert");
    assert.deepEqual(stripe.eingezogen(), []);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
});

test("Zwei Rechnungen sind offen, die neue Karte bezahlt nur die ältere: 402, die zweite bleibt offen, der Kunde ist noch nicht aktiv", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], einzuege: [ZAHLUNG.GELINGT, ZAHLUNG.ABGELEHNT] });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h, BEIDE_RECHNUNGEN), ABGELEHNT);
    await zahlungBleibtOffen(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AELTERE));
  assert.equal(stripe.objekt(AKTUELLE).status, "open");
});

test("Zahlung offen, die Bank verlangt eine Freigabe: die Seite bekommt das clientSecret, nach der Freigabe ist der Kunde aktiv, eine Zahlung, auch wenn die Seite den Auftrag wiederholt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ einzuege: [ZAHLUNG.FREIGABE] });
  await mitSchulden(stripe, async (h) => {
    await verlangtFreigabe(h, stripe, { kennung: AKTUELLE, angekuendigt: EINE_RECHNUNG });
    await zahlungBleibtOffen(h);
    stripe.monatszahlungAbschliessen(AKTUELLE);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
});

test("Zwei Rechnungen sind offen, die Bank verlangt für die ältere eine Freigabe: die zweite bleibt bis dahin unberührt, derselbe Auftrag mit dem ursprünglich angekündigten Betrag bezahlt sie danach", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], einzuege: [ZAHLUNG.FREIGABE, ZAHLUNG.GELINGT] });
  await mitSchulden(stripe, async (h) => {
    await verlangtFreigabe(h, stripe, { kennung: AELTERE, angekuendigt: BEIDE_RECHNUNGEN });
    assert.deepEqual(stripe.eingezogen(), []);
    stripe.monatszahlungAbschliessen(AELTERE);
    assert.deepEqual(await uebernehme(h, BEIDE_RECHNUNGEN), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AELTERE, AKTUELLE));
});

test("Zahlung offen, die Lastschrift läuft noch: „processing“ statt Erfolg, auch beim zweiten Klick, danach ist der Kunde mit einer Zahlung aktiv", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ einzuege: [ZAHLUNG.LAEUFT], mittel: LASTSCHRIFT });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h), LAEUFT_NOCH);
    assert.deepEqual(await uebernehme(h), LAEUFT_NOCH);
    stripe.monatszahlungAbschliessen(AKTUELLE);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h, { mittel: { id: LASTSCHRIFT.id, type: "sepa_debit", last4: "3000" } });
  });
  assert.deepEqual(stripe.eingezogen(), [{ rechnung: AKTUELLE, mittel: LASTSCHRIFT.id }]);
});

test("Zahlung offen, Doppelklick und danach noch ein Klick: jede Antwort meldet Erfolg, die Rechnung ist einmal bezahlt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden();
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await Promise.all([uebernehme(h), uebernehme(h)]), [ERLEDIGT, ERLEDIGT]);
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
});

test("Stripe zieht die ältere von zwei offenen Rechnungen selbst ein, während Hermes sie bezahlen will: Erfolg, jede Rechnung ist einmal bezahlt", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN]: (_adresse, _optionen, antworten) => {
      delete stoerung[STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN];
      stripe.selbstEinziehen(AELTERE, VISA.id);
      return antworten();
    },
  };
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], stoerung });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h, BEIDE_RECHNUNGEN), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), [{ rechnung: AELTERE, mittel: VISA.id }, ...mitNeuerKarte(AKTUELLE)]);
});

test("Zahlung offen, neue Karte: bezahlt werden nur offene Rechnungen dieses Abos, keine eines anderen Abos oder Kunden, keine ohne Abo, keine stornierte", async (t) => {
  haltUhrAn(t);
  const vomAbo = (subscription) => ({ type: "subscription_details", subscription_details: { subscription } });
  const andere = [
    { id: "in_altes_abo", status: "open", parent: vomAbo("sub_frueher") },
    { id: "in_ohne_abo", status: "open", parent: null },
    { id: "in_storniert", status: "void" },
    { id: FREMD.rechnung, status: "open", customer: FREMD.kunde, parent: vomAbo(FREMD.abo) },
  ];
  const stripe = stripeMitSchulden({ rechnungen: andere.map((angaben) => rechnung({ created: VORPERIODE, ...angaben })) });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
  for (const { id, status } of andere) assert.equal(stripe.objekt(id).status, status, `${id} bleibt unverändert`);
});

test("Zahlung offen, neben Rechnungen, die nicht dazugehören: abgebucht wird genau, was der Stand vorher als fällig (dueCents) nennt", async (t) => {
  haltUhrAn(t);
  const WOCHE_S = 604_800;
  const weitere = [
    { id: "in_altes_abo", status: "open", parent: { type: "subscription_details", subscription_details: { subscription: "sub_frueher" } } },
    { id: "in_ohne_abo", status: "open", parent: null },
    { id: "in_uneinbringlich", status: "uncollectible" },
  ].map((angaben, stelle) => rechnung({ created: VORPERIODE - (stelle + 1) * WOCHE_S, ...angaben }));
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], rechnungen: weitere });
  await mitSchulden(stripe, async (h) => {
    const { invoices } = (await h.hole(STAND)).body;
    const angekuendigt = invoices.filter(({ dueCents }) => dueCents !== null).map(({ createdAt, dueCents }) => ({ createdAt, cent: dueCents }));
    const summe = angekuendigt.reduce((bisher, { cent }) => bisher + cent, 0);
    assert.deepEqual(await uebernehme(h, summe), ERLEDIGT);
    const abgebucht = stripe.eingezogen().map(({ rechnung: kennung }) => stripe.objekt(kennung)).map(({ created, amount_paid }) => ({ createdAt: created, cent: amount_paid }));
    assert.deepEqual(angekuendigt.toSorted((links, rechts) => links.createdAt - rechts.createdAt), abgebucht);
  });
});

test("Das Abo ist aktiv und eine Rechnung noch offen, neue Karte: Hermes bezahlt sie nicht", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ felder: { status: "active" } });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await uebernehme(h, 0), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), []);
  assert.equal(stripe.objekt(AKTUELLE).status, "open");
});

const ZU_WENIG_ANGEKUENDIGT = [
  { fall: "nichts angekündigt, die Angabe fehlt", angekuendigt: undefined },
  { fall: "nichts angekündigt", angekuendigt: 0 },
  { fall: "ein Cent zu wenig angekündigt", angekuendigt: EINE_RECHNUNG - 1 },
  { fall: "nur eine von zwei Rechnungen angekündigt", angekuendigt: EINE_RECHNUNG, offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG] },
];

for (const { fall, angekuendigt, offene = [AKTUELLE_RECHNUNG] } of ZU_WENIG_ANGEKUENDIGT) {
  test(`Zahlung offen, dem Kunden wurde weniger genannt als fällig ist (${fall}): 409, bei Stripe ändert sich nichts, erst der Auftrag mit dem vollen Betrag bucht ab`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitSchulden({ offene });
    await mitSchulden(stripe, async (h) => {
      assert.deepEqual(await h.sende(UEBERNEHMEN, { body: { setupIntentId: EINRICHTUNG, announcedCents: angekuendigt } }), NICHT_ANGEKUENDIGT);
      assert.deepEqual(stripe.schreibzugriffe(), [], "Hermes ändert bei Stripe etwas, obwohl der Kunde den Betrag nicht kennt");
      await zahlungBleibtOffen(h, { mittel: ALTE_KARTE });
      assert.deepEqual(await uebernehme(h, offene.length * EINE_RECHNUNG), ERLEDIGT);
      await istAktiv(h);
    });
    assert.equal(stripe.eingezogen().length, offene.length);
  });
}

const GUTHABEN = 394;
const GENUG_ANGEKUENDIGT = [
  { fall: "mehr als fällig ist, eine der beiden Rechnungen ist inzwischen bezahlt", angekuendigt: BEIDE_RECHNUNGEN },
  { fall: "genau der Rest, den das Guthaben nicht deckt", angekuendigt: EINE_RECHNUNG - GUTHABEN, offene: [{ ...AKTUELLE_RECHNUNG, amount_due: EINE_RECHNUNG - GUTHABEN }] },
];

for (const { fall, angekuendigt, offene } of GENUG_ANGEKUENDIGT) {
  test(`Zahlung offen, angekündigt ist ${fall}: die Rechnung ist bezahlt, der Kunde wieder aktiv`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitSchulden({ offene });
    await mitSchulden(stripe, async (h) => {
      assert.deepEqual(await uebernehme(h, angekuendigt), ERLEDIGT);
      await istAktiv(h);
    });
    assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
  });
}

test("Zahlung offen, dazu die unbezahlte Rechnung eines Wechsels zu Pro: sie zählt nicht zum fälligen Betrag und wird storniert, bezahlt wird nur die Monatsrechnung", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], felder: { pending_update: { expires_at: PERIODE.ende } } });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h, EINE_RECHNUNG), ERLEDIGT);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AELTERE));
  assert.equal(stripe.objekt(AKTUELLE).status, "void");
});

test("Während Hermes die neue Karte hinterlegt, wird eine zweite Rechnung fällig: Hermes bucht sie nicht ab, denn der Kunde kennt sie nicht", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN]: (_adresse, _optionen, antworten) => {
      stripe.objekt(AELTERE).status = "open";
      return antworten();
    },
  };
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], stoerung });
  stripe.objekt(AELTERE).status = "draft";
  await mitSchulden(stripe, async (h) => {
    await uebernehme(h, EINE_RECHNUNG);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
  assert.equal(stripe.objekt(AELTERE).status, "open");
});

for (const announcedCents of ["alles", -1, 5.94]) {
  test(`Der angekündigte Betrag ist unbrauchbar (${JSON.stringify(announcedCents)}): 400, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitSchulden();
    await mitSchulden(stripe, async (h) => {
      assert.equal((await uebernehme(h, announcedCents)).status, 400);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const AUSFAELLE = [
  { fall: "beim Lesen der offenen Rechnungen", aufruf: STRIPE_AUFRUF.RECHNUNGEN, karte: "es gilt noch die alte Karte", mittel: ALTE_KARTE },
  { fall: "beim Bezahlen", aufruf: STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN },
  { fall: "beim Nachlesen einer abgelehnten Zahlung", aufruf: STRIPE_ZAHLUNGSAUFRUF.RECHNUNG, einzuege: [ZAHLUNG.ABGELEHNT, ZAHLUNG.GELINGT] },
];

for (const { fall, aufruf, einzuege, karte = "die neue Karte ist hinterlegt", mittel = NEUE_KARTE } of AUSFAELLE) {
  for (const { art, ausfall, ausloesen } of [
    { art: "meldet einen Fehler", ausfall: meldetFehler, ausloesen: (lauf) => lauf() },
    { art: "antwortet nicht", ausfall: antwortetNie, ausloesen: mitKurzerFrist },
  ]) {
    test(`Zahlung offen, neue Karte, Stripe ${art} ${fall}: 502, ${karte}, die Rechnung offen, ein neuer Klick bezahlt sie einmal`, async (t) => {
      haltUhrAn(t);
      const stoerung = { [aufruf]: ausfall };
      const stripe = stripeMitSchulden({ stoerung, einzuege });
      await mitSchulden(stripe, async (h) => {
        await ausloesen(async () => assert.deepEqual(await uebernehme(h), NICHT_VERFUEGBAR));
        delete stoerung[aufruf];
        await zahlungBleibtOffen(h, { mittel });
        assert.equal(stripe.objekt(AKTUELLE).status, "open");
        assert.deepEqual(await uebernehme(h), ERLEDIGT);
        await istAktiv(h);
      });
      assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
    });
  }
}

test("Zahlung offen, Stripe bucht ab, aber die Antwort kommt nicht an: 502 nach der langen Frist für Zahlungen, der nächste Klick meldet Erfolg ohne zweite Zahlung", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN]: async (adresse, optionen, antworten) => {
      await antworten();
      return antwortetNie(adresse, optionen);
    },
  };
  const stripe = stripeMitSchulden({ stoerung });
  await mitSchulden(stripe, async (h) => {
    const fristen = await mitKurzerFrist(async () => assert.deepEqual(await uebernehme(h), NICHT_VERFUEGBAR));
    assert.equal(Math.max(...fristen), ZAHLUNGSFRIST_MS, "eine Zahlung darf länger dauern als andere Aufrufe");
    delete stoerung[STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN];
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
});

for (const [ausgang, ergebnis] of [
  [ZAHLUNG.ABGELEHNT, "payment_failed"],
  [ZAHLUNG.FREIGABE, "requires_action"],
  [ZAHLUNG.LAEUFT, "processing"],
]) {
  test(`Zahlung offen, neue Karte (${ausgang}): das Protokoll nennt das Ergebnis ${ergebnis}, das clientSecret steht weder im Protokoll noch im Log`, async (t) => {
    haltUhrAn(t);
    const log = betreiberLog(t);
    const stripe = stripeMitSchulden({ einzuege: [ausgang] });
    await mitSchulden(stripe, async (h) => {
      await uebernehme(h);
      const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
      assert.equal(eintraege.length, 1, `ein Eintrag mit outcome=, Protokoll: ${JSON.stringify(h.protokoll)}`);
      assert.match(eintraege[0], new RegExp(`\\boutcome=${ergebnis}\\b`));
      assert.ok(![...h.protokoll, ...log.zeilen].join("\n").includes(stripe.objekt(`pi_${AKTUELLE}`).client_secret));
    });
  });
}

test("Messwert: das Bezahlen der offenen Rechnung zählt einmal unter „rechnung-bezahlen“", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitSchulden();
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitSchulden(stripe, async (h) => {
      assert.deepEqual(await uebernehme(h), ERLEDIGT);
    });
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });
  assert.deepEqual(
    punkte.filter(({ vorgang }) => vorgang === "rechnung-bezahlen"),
    [{ anbieter: "stripe", vorgang: "rechnung-bezahlen", ergebnis: "ok", wert: 1 }],
    `der Export enthält: ${JSON.stringify(punkte)}`,
  );
});

test("Zahlung offen, Stripe scheitert beim Bezahlen der Rechnung mit HTTP 500: 502, das Log nennt dem Betreiber den Stripe-Aufruf", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitSchulden({ stoerung: { [STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN]: meldetFehler } });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h), NICHT_VERFUEGBAR);
  });
  pruefeEineZeile(log, ["payInvoice", "HTTP 500"], "der Betreiber sieht, welcher Stripe-Aufruf scheiterte");
});

test("Jemand storniert bei Stripe die ältere von zwei offenen Rechnungen, während Hermes sie bezahlen will: Erfolg, die aktuelle ist mit der neuen Karte bezahlt, die ältere bleibt storniert", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN]: (_adresse, _optionen, antworten) => {
      delete stoerung[STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN];
      stripe.objekt(AELTERE).status = "void";
      return antworten();
    },
  };
  const stripe = stripeMitSchulden({ offene: [AKTUELLE_RECHNUNG, AELTERE_RECHNUNG], stoerung });
  await mitSchulden(stripe, async (h) => {
    assert.deepEqual(await uebernehme(h, BEIDE_RECHNUNGEN), ERLEDIGT);
    await istAktiv(h);
  });
  assert.deepEqual(stripe.eingezogen(), mitNeuerKarte(AKTUELLE));
  assert.equal(stripe.objekt(AELTERE).status, "void");
});

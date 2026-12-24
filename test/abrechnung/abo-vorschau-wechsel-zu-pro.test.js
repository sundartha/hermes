import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  FREMD,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, betreiberLog, pruefeEineZeile } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, differenzzeile, monatszeile, phase, posten } from "../helpers/stripe-mit-gedaechtnis.js";

const VORSCHAU = "/api/self-service/billing/subscription/upgrade-preview";
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const JETZT = 1782907200;
const KURZ_VOR_DER_NAECHSTEN_SEKUNDE = new Date(JETZT * 1000 + 900);
const WECHSEL = Object.freeze({ total: 397, amount_due: 297 });
const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business" });
const GEKUENDIGT = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });

const stripeMitWechsel = ({ wechselBetrag = {}, ...rest }) =>
  stripeMit({ ...rest, wechselBetrag: { ...WECHSEL, ...wechselBetrag } });

async function vorschauBei(stripe, { pfad = VORSCHAU, ...kunde } = {}) {
  let antwort;
  await mitKunde({ stripe, ...kunde }, async ({ hole }) => {
    antwort = await hole(pfad);
  });
  assert.deepEqual(stripe.schreibzugriffe(), [], "Ansehen ändert bei Stripe nichts");
  return antwort;
}

async function gezeigterBetrag(t, stripe, optionen) {
  t.mock.timers.enable({ apis: ["Date"], now: KURZ_VOR_DER_NAECHSTEN_SEKUNDE });
  const { status, body } = await vorschauBei(stripe, optionen);
  assert.equal(status, 200, `der Kunde sieht den Betrag, Antwort: ${JSON.stringify(body)}`);
  return body;
}

const zeitpunkteBeiStripe = (stripe) =>
  stripe.aufrufe.filter(({ name }) => name === STRIPE_AUFRUF.VORSCHAU).map(({ felder }) => felder.get("subscription_details[proration_date]"));

const LAUFENDER_STARTER = [
  { fall: "ohne Vormerkung", abos: [abo()] },
  { fall: "Kündigung zum Ende des bezahlten Monats vorgemerkt", abos: [abo(GEKUENDIGT)] },
  { fall: "Kündigung zu festem Datum vorgemerkt", abos: [abo({ cancel_at: FOLGEPERIODE.ende })] },
  {
    fall: "erster Monat nach dem Wechsel von Pro, Zeitplan hängt noch am Abo",
    abos: [abo({ schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(STARTER, PERIODE)], 1)],
  },
  {
    fall: "ein früherer Wechsel zu Pro ist noch unbezahlt",
    abos: [abo({ pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: "in_wechsel" })],
    rechnungen: [rechnung({ id: "in_wechsel", status: "open", total: PRO_MIT_STEUER, amount_due: PRO_MIT_STEUER })],
  },
  { fall: "neben einem nie bezahlten Abo", abos: [abo({ id: "sub_nie_bezahlt", status: "incomplete", preis: PRO }), abo()] },
];

for (const { fall, ...bestand } of LAUFENDER_STARTER) {
  test(`Vorschau auf Pro, Starter ${fall}: der Kunde sieht genau den Betrag, den Stripe heute abbucht, und den Zeitpunkt der Rechnung`, async (t) => {
    const stripe = stripeMitWechsel(bestand);
    assert.deepEqual(await gezeigterBetrag(t, stripe), { amountCents: WECHSEL.amount_due, currency: "eur", prorationDate: JETZT });
    assert.deepEqual(zeitpunkteBeiStripe(stripe), [String(JETZT)], "Stripe hat mit dem gezeigten Zeitpunkt gerechnet");
  });
}

const UNSICHERE_BETRAEGE = [
  { fall: "die Vorschau enthält eine normale Monatszeile", wechselBetrag: { zeilen: [differenzzeile(397), monatszeile(PRO)] } },
  { fall: "die Vorschau nennt keine Zeile", wechselBetrag: { zeilen: [] } },
  { fall: "die Vorschau hat mehr Zeilen, als Stripe mitschickt", wechselBetrag: { weitere: true } },
  {
    fall: "die Vorschau enthält einen Posten, der nicht zum Wechsel gehört",
    wechselBetrag: {
      zeilen: [
        differenzzeile(397),
        { object: "line_item", amount: 500, parent: { type: "invoice_item_details", invoice_item_details: { proration: false }, subscription_item_details: null } },
      ],
    },
  },
];

for (const { fall, wechselBetrag } of UNSICHERE_BETRAEGE) {
  test(`Vorschau auf Pro, ${fall}: 502 statt eines falschen Betrags`, async () => {
    const stripe = stripeMitWechsel({ abos: [abo()], wechselBetrag });
    assert.deepEqual(await vorschauBei(stripe), NICHT_VERFUEGBAR);
    assert.equal(zeitpunkteBeiStripe(stripe).length, 1, "Stripe wurde nach dem Betrag gefragt");
  });
}

const proMitVorgemerktemStarter = () => ({
  abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
  objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
});

const PRO_MIT_VORMERKUNG = [
  { fall: "vorgemerktem Wechsel zu Starter", ...proMitVorgemerktemStarter() },
  { fall: "Kündigung zum Ende des bezahlten Monats", abos: [abo({ preis: PRO, ...GEKUENDIGT })] },
  { fall: "Kündigung zu festem Datum", abos: [abo({ preis: PRO, cancel_at: FOLGEPERIODE.ende })] },
];

for (const { fall, ...bestand } of PRO_MIT_VORMERKUNG) {
  test(`Vorschau auf Pro, Pro mit ${fall}: 0 Cent, denn Pro ist schon bezahlt`, async (t) => {
    const gezeigt = await gezeigterBetrag(t, stripeMitWechsel(bestand), { kopie: PRO_KOPIE });
    assert.deepEqual(gezeigt, { amountCents: 0, currency: "eur", prorationDate: JETZT });
  });
}

const zweiPosten = { object: "list", data: [posten(STARTER, { periode: PERIODE }), posten({ ...PRO, id: "price_zusatz" }, { id: "si_zusatz", periode: PERIODE })] };
const OHNE_KUNDE = { kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } };
const KEINE_VORSCHAU = [
  { fall: "Pro ohne Vormerkung", abos: [abo({ preis: PRO })], kunde: { kopie: PRO_KOPIE }, error: "upgrade_not_possible" },
  {
    fall: "Pro, dessen Zeitplan den Tarif behält",
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)])],
    kunde: { kopie: PRO_KOPIE },
    error: "upgrade_not_possible",
  },
  { fall: "Zahlung offen (past_due)", abos: [abo({ status: "past_due" })], error: "upgrade_not_possible" },
  { fall: "Zahlung offen (unpaid)", abos: [abo({ status: "unpaid" })], error: "upgrade_not_possible" },
  { fall: "Abo mit zwei Posten", abos: [abo({ items: zweiPosten })], error: "upgrade_not_possible" },
  { fall: "Starter mit zwei Posten und vorgemerkter Kündigung", abos: [abo({ items: zweiPosten, ...GEKUENDIGT })], error: "upgrade_not_possible" },
  { fall: "nie bei Stripe gewesen", abos: [], kunde: { ...OHNE_KUNDE, kundeBeiStripe: false }, error: "no_customer" },
  { fall: "kein Abo", abos: [], kunde: OHNE_KUNDE, error: "no_subscription" },
  {
    fall: "Abo beendet",
    abos: [abo({ status: "canceled", ended_at: PERIODE.beginn })],
    kunde: { kontoStatus: "suspended", kopie: { ...LAUFENDE_KOPIE, zustand: "beendet" } },
    error: "no_subscription",
  },
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })], error: "subscription_unclear" },
  {
    fall: "Pro, dessen Zeitplan später einen Preis ohne Tarif bucht",
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase({ ...STARTER, id: "price_unbekannt" }, FOLGEPERIODE)])],
    kunde: { kopie: PRO_KOPIE },
    error: "subscription_unclear",
  },
  { fall: "Preis gehört zu keinem Tarif", abos: [abo({ preis: { ...STARTER, id: "price_unbekannt" } })], error: "subscription_unclear" },
];

for (const { fall, kunde, error, ...bestand } of KEINE_VORSCHAU) {
  test(`Vorschau auf Pro, ${fall}: 409 ${error}, kein Betrag`, async () => {
    assert.deepEqual(await vorschauBei(stripeMitWechsel(bestand), kunde), { status: 409, body: { error } });
  });
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const STRIPE_AUSFAELLE = [
  { aufruf: STRIPE_AUFRUF.ABO_LISTE, bestand: { abos: [abo()] } },
  { aufruf: STRIPE_AUFRUF.ABO, bestand: proMitVorgemerktemStarter() },
  { aufruf: STRIPE_AUFRUF.VORSCHAU, bestand: { abos: [abo()] } },
];

for (const { aufruf, bestand } of STRIPE_AUSFAELLE) {
  test(`Vorschau auf Pro, Stripe meldet einen Fehler (${aufruf}): 502 ohne Rohantwort`, async () => {
    const stripe = stripeMitWechsel({ ...bestand, stoerung: { [aufruf]: meldetFehler } });
    assert.deepEqual(await vorschauBei(stripe), NICHT_VERFUEGBAR);
  });

  test(`Vorschau auf Pro, Stripe antwortet nicht (${aufruf}): 502 nach der Frist`, async () => {
    const stripe = stripeMitWechsel({ ...bestand, stoerung: { [aufruf]: antwortetNie } });
    await mitKunde({ stripe }, async ({ hole }) => {
      await mitKurzerFrist(async () => assert.deepEqual(await hole(VORSCHAU), NICHT_VERFUEGBAR));
    });
  });
}

test("Vorschau auf Pro, Stripe liefert keinen sicheren Betrag: 502, das Log nennt das Abo", async (t) => {
  const log = betreiberLog(t);
  const stripe = stripeMitWechsel({ abos: [abo()], wechselBetrag: { zeilen: [] } });
  assert.deepEqual(await vorschauBei(stripe), NICHT_VERFUEGBAR);
  pruefeEineZeile(log, [KUNDE.abo], "der Betreiber sieht, bei welchem Abo der Betrag unsicher war");
});

test("Vorschau auf Pro, Stripe lehnt die Vorschau ab (HTTP 500): 502, das Log nennt den gescheiterten Vorgang", async (t) => {
  const log = betreiberLog(t);
  const stripe = stripeMitWechsel({ abos: [abo()], stoerung: { [STRIPE_AUFRUF.VORSCHAU]: meldetFehler } });
  assert.deepEqual(await vorschauBei(stripe), NICHT_VERFUEGBAR);
  pruefeEineZeile(log, ["previewPlanChange", "HTTP 500"], "der Betreiber sieht, welcher Vorgang bei Stripe scheiterte");
});

test("Messwerte: die Vorschau auf Pro zählt einmal unter ihrem Namen", async (t) => {
  const stripe = stripeMitWechsel({ abos: [abo()] });
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await gezeigterBetrag(t, stripe);
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });
  assert.deepEqual(
    punkte.filter(({ vorgang }) => vorgang === "tarifwechsel-vorschau"),
    [{ anbieter: "stripe", vorgang: "tarifwechsel-vorschau", ergebnis: "ok", wert: 1 }],
    `der Export enthält: ${JSON.stringify(punkte)}`,
  );
});

test("Vorschau auf Pro: fremde Kennungen, Preise und Zeitpunkte in der Anfrage haben keine Wirkung", async (t) => {
  const stripe = stripeMitWechsel({
    abos: [abo(), abo({ id: FREMD.abo, customer: FREMD.kunde })],
    objekte: [{ ...stripeKunde(), id: FREMD.kunde }],
  });
  const fremd = new URLSearchParams({
    customer: FREMD.kunde,
    customerId: FREMD.kunde,
    subscription: FREMD.abo,
    subscriptionId: FREMD.abo,
    price: STARTER.id,
    prorationDate: String(PERIODE.ende - 1),
  });
  const gezeigt = await gezeigterBetrag(t, stripe, { pfad: `${VORSCHAU}?${fremd}` });
  assert.deepEqual(gezeigt, { amountCents: WECHSEL.amount_due, currency: "eur", prorationDate: JETZT });
  const gefragt = stripe.aufrufe.map(({ pfad, felder }) => `${pfad}?${felder}`);
  assert.deepEqual(gefragt.filter((aufruf) => aufruf.includes("fremd")), []);
  const preise = stripe.aufrufe.flatMap(({ felder }) => felder.getAll("subscription_details[items][0][price]"));
  assert.deepEqual(preise, [PRO.id], "Stripe rechnet den Wechsel zu Pro");
});

test("Vorschau auf Pro ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeMitWechsel({ abos: [abo()] });
  await mitKunde({ stripe }, async ({ hole }) => {
    assert.equal((await hole(VORSCHAU, {})).status, 401);
  });
  assert.deepEqual(stripe.aufrufe, []);
});

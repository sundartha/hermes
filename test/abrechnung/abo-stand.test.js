import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { ERSATZ_ZUGANG_TESTWERT, STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { schweigeBisZurFrist } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER, aboVon, kennungenVon, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";

const STAND = "/api/self-service/billing/subscription";
const VORMONAT = 1764547200;
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const STRIPE_FRIST_MS = 10_000;
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });

const { nachbau, angemeldeterKunde, angemeldeterBesucher, holeOhneAnmeldung, weiteresHermes } = await starteHermesMitNachbau({ after });

const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const RECHNUNGEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices" });
const VORSCHAU = Object.freeze({ methode: "POST", pfad: "/v1/invoices/create_preview" });
const aboLesen = (name) => ({ methode: "GET", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });

async function beiStripe(name) {
  const { kunde, abo } = kennungenVon(name);
  const lies = async (pfad) => {
    const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF });
    const text = await antwort.text();
    assert.equal(antwort.status, 200, `bei Stripe ist GET ${pfad} lesbar, bekam: ${text}`);
    return JSON.parse(text);
  };
  return { abo: await lies(`/v1/subscriptions/${abo}?expand[]=customer`), rechnungen: await lies(`/v1/invoices?customer=${kunde}`) };
}

test("Laufendes Starter-Abo: der Kunde sieht Tarif, Preis, nächste Abbuchung, Karte und Rechnungen, und bei Stripe bleibt alles, wie es war", async () => {
  const rechnungen = [
    rechnungVon("erfolg"),
    rechnungVon("erfolg", { id: "in_guthaben", created: VORMONAT, amount_due: 0, invoice_pdf: "https://pay.stripe.test/in_guthaben/pdf" }),
  ];
  const kunde = await angemeldeterKunde("erfolg", starterBestand("erfolg", { rechnungen }));
  const vorher = await beiStripe("erfolg");

  assert.deepEqual(await kunde.hole(STAND), {
    status: 200,
    body: {
      subscription: {
        planSlug: "starter",
        zustand: "aktiv",
        priceCents: 499,
        currency: "eur",
        currentPeriodEnd: PERIODE.ende,
        cancelAt: null,
        scheduledChange: null,
        nextCharge: { amountCents: 594, currency: "eur", at: PERIODE.ende },
      },
      paymentMethod: { id: "pm_erfolg", type: "card", last4: "4242" },
      invoices: [
        { createdAt: PERIODE.beginn, amountCents: 594, currency: "eur", status: "paid", pdfUrl: "https://pay.stripe.test/in_erfolg/pdf", dueCents: null },
        { createdAt: VORMONAT, amountCents: 594, currency: "eur", status: "paid", pdfUrl: "https://pay.stripe.test/in_guthaben/pdf", dueCents: null },
      ],
      publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    },
  });
  assert.deepEqual(await beiStripe("erfolg"), vorher, "Ansehen ändert bei Stripe nichts");
});

const phase = ({ id }, { beginn, ende }) => ({ start_date: beginn, end_date: ende, items: [{ price: id }] });
const bestandMitZeitplan = (name, { preis, folgepreis }) => {
  const { kunde: customer, abo: subscription, zeitplan } = kennungenVon(name);
  const items = { data: [{ price: preis.id, current_period_start: PERIODE.beginn, current_period_end: PERIODE.ende }] };
  return starterBestand(name, {
    abos: [aboVon(name, { schedule: zeitplan, items })],
    zeitplaene: [{ id: zeitplan, customer, subscription, phases: [phase(preis, PERIODE), phase(folgepreis, FOLGEPERIODE)] }],
  });
};

test("Pro mit vorgemerktem Wechsel zu Starter: der Kunde sieht Pro, den Wechsel mit Datum und als nächste Abbuchung den Starter-Betrag", async () => {
  const kunde = await angemeldeterKunde("wechsel", bestandMitZeitplan("wechsel", { preis: PRO, folgepreis: STARTER }));
  const { status, body } = await kunde.hole(STAND);

  assert.equal(status, 200, `der Kunde bekommt seinen Stand, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, priceCents, scheduledChange, nextCharge } = body.subscription;
  assert.deepEqual(
    { planSlug, priceCents, scheduledChange, nextCharge },
    {
      planSlug: "business",
      priceCents: 999,
      scheduledChange: { planSlug: "starter", at: PERIODE.ende },
      nextCharge: { amountCents: 594, currency: "eur", at: PERIODE.ende },
    },
  );
});

test("Abo beendet: der Kunde sieht kein Abo mehr, seine alten Rechnungen aber weiter", async () => {
  const kunde = await angemeldeterKunde("beendet", starterBestand("beendet", { abos: [aboVon("beendet", { status: "canceled", ended_at: PERIODE.beginn })] }));

  assert.deepEqual(await kunde.hole(STAND), {
    status: 200,
    body: {
      subscription: null,
      paymentMethod: null,
      invoices: [{ createdAt: PERIODE.beginn, amountCents: 594, currency: "eur", status: "paid", pdfUrl: "https://pay.stripe.test/in_beendet/pdf", dueCents: null }],
      publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    },
  });
});

const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const STRIPE_AUFRUFE = [
  { aufruf: "Liste der Abos", name: "ausfall_abo_liste", weg: ABO_LISTE },
  { aufruf: "einzelnes Abo", name: "ausfall_abo", weg: aboLesen("ausfall_abo") },
  { aufruf: "Liste der Rechnungen", name: "ausfall_rechnungen", weg: RECHNUNGEN },
  { aufruf: "Vorschau der nächsten Rechnung", name: "ausfall_vorschau", weg: VORSCHAU },
];

for (const { aufruf, name, weg } of STRIPE_AUFRUFE) {
  test(`Stripe meldet einen Fehler (${aufruf}): der Kunde bekommt 502 billing_unavailable ohne den Text von Stripe, keinen lückenhaften Stand`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name));
    await nachbau.bestelle({ ...weg, ...FEHLER_VON_STRIPE });

    assert.deepEqual(await kunde.hole(STAND), NICHT_VERFUEGBAR);
  });
}

for (const { fall, name, weg, inhalt } of [
  { fall: "unlesbar", name: "unlesbar", weg: ABO_LISTE, inhalt: "<html>kein json</html>" },
  { fall: "ohne die Liste der Abos", name: "ohne_liste", weg: ABO_LISTE, inhalt: JSON.stringify({ object: "list", has_more: false }) },
]) {
  test(`Stripe antwortet ${fall}: der Kunde bekommt 502 billing_unavailable statt eines lückenhaften Stands`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name));
    await nachbau.bestelle({ ...weg, status: 200, inhalt });

    assert.deepEqual(await kunde.hole(STAND), NICHT_VERFUEGBAR);
  });
}

test("Stripe antwortet nicht: nach 10 Sekunden bekommt der Kunde 502 billing_unavailable, der nächste Aufruf zeigt den Stand wieder", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("schweigen", starterBestand("schweigen"));

  const antwort = await schweigeBisZurFrist(t, nachbau, { weg: aboLesen("schweigen"), fristMs: STRIPE_FRIST_MS, anfrage: () => kunde.hole(STAND) });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  const { status, body } = await kunde.hole(STAND);
  assert.deepEqual({ status, tarif: body.subscription?.planSlug }, { status: 200, tarif: "starter" }, "sobald Stripe antwortet, kommt der Stand");
});

test("Ohne Anmeldung: 401, und bei Stripe kommt keine Anfrage an", async () => {
  const vorher = await nachbau.anfragen();
  const { status } = await holeOhneAnmeldung(STAND);
  assert.equal(status, 401);
  assert.deepEqual(await nachbau.anfragen(), vorher);
});

test("Unklarer vorgemerkter Wechsel, während Rechnungen und Vorschau ausfallen: der Kunde bekommt 409 subscription_unclear, nicht 502", async (t) => {
  const kunde = await angemeldeterKunde("unklar", bestandMitZeitplan("unklar", { preis: STARTER, folgepreis: { id: "price_unbekannt" } }));
  for (const weg of [RECHNUNGEN, VORSCHAU]) {
    const bestellung = await nachbau.bestelle({ ...weg, ...FEHLER_VON_STRIPE });
    t.after(() => nachbau.nimmZurueck(bestellung));
  }

  assert.deepEqual(await kunde.hole(STAND), { status: 409, body: { error: "subscription_unclear" } });
});

test("Noch nie gekauft: der Kunde sieht einen leeren Stand, und bei Stripe kommt keine Anfrage an", async () => {
  const besucher = await angemeldeterBesucher("nie_gekauft");
  const vorher = await nachbau.anfragen();

  assert.deepEqual(await besucher.hole(STAND), {
    status: 200,
    body: { subscription: null, paymentMethod: null, invoices: [], publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH },
  });
  assert.deepEqual(await nachbau.anfragen(), vorher);
});

test("Fremde Kennungen in der Anfrage haben keine Wirkung: gleiche Antwort, und Stripe wird nur nach dem eigenen Kunden gefragt", async () => {
  const fremd = kennungenVon("fremd");
  await nachbau.legeStripeBestandAn(
    starterBestand("fremd", { abos: [aboVon("fremd", { items: { data: [{ price: PRO.id, current_period_start: PERIODE.beginn, current_period_end: PERIODE.ende }] } })] }),
  );
  const kunde = await angemeldeterKunde("eigen", starterBestand("eigen"));
  const ohne = await kunde.hole(STAND);
  const bisher = (await nachbau.anfragen()).length;

  const angaben = new URLSearchParams({ customer: fremd.kunde, customerId: fremd.kunde, subscription: fremd.abo, subscriptionId: fremd.abo, invoice: fremd.rechnung });
  const mit = await kunde.hole(`${STAND}?${angaben}`);

  assert.deepEqual({ status: ohne.status, tarif: ohne.body.subscription?.planSlug }, { status: 200, tarif: "starter" });
  assert.deepEqual(mit, ohne);
  const gefragt = (await nachbau.anfragen()).slice(bisher).map(({ pfad, abfrage, inhalt }) => `${pfad}?${abfrage} ${inhalt}`);
  assert.deepEqual(gefragt.filter((anfrage) => anfrage.includes("fremd")), []);
  const gefragteKunden = gefragt.flatMap((anfrage) => anfrage.match(/cus_\w+/g) ?? []);
  assert.deepEqual([...new Set(gefragteKunden)], [kennungenVon("eigen").kunde]);
});

for (const { fall, name, abrechnung, erwartet } of [
  { fall: "ist eingestellt: der Stand nennt ihn", name: "schluessel", abrechnung: {}, erwartet: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH },
  { fall: "fehlt: der Stand kommt trotzdem und nennt keinen", name: "ohne_schluessel", abrechnung: { stripePublishableKey: "" }, erwartet: null },
]) {
  test(`Der veröffentlichbare Schlüssel für Stripe.js ${fall}, den geheimen nie`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name));
    const { status, body } = await kunde.hole(STAND, await weiteresHermes(abrechnung));

    assert.deepEqual({ status, tarif: body.subscription?.planSlug, schluessel: body.publishableKey }, { status: 200, tarif: "starter", schluessel: erwartet });
    assert.ok(!JSON.stringify(body).includes(ERSATZ_ZUGANG_TESTWERT), "der geheime Schlüssel steht in der Antwort");
  });
}

const gezaehlteAufrufe = (kunde, vorgang) =>
  mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await kunde.hole(STAND);
    await telemetrie.spuele();
    return zaehlerPunkte(exporte).filter((punkt) => punkt.vorgang === vorgang);
  });

const STRIPE_VORGAENGE = [
  { vorgang: "abo-stand-lesen", wegZu: aboLesen },
  { vorgang: "rechnungen-lesen", wegZu: () => RECHNUNGEN },
  { vorgang: "rechnung-vorschau", wegZu: () => VORSCHAU },
];

for (const { vorgang, wegZu } of STRIPE_VORGAENGE) {
  test(`Messwerte: ein gelungener Aufruf zählt einmal als ${vorgang} mit Ergebnis ok`, async () => {
    const name = `gelungen_${vorgang}`;
    const kunde = await angemeldeterKunde(name, starterBestand(name));
    assert.deepEqual(await gezaehlteAufrufe(kunde, vorgang), [{ anbieter: "stripe", vorgang, ergebnis: "ok", wert: 1 }]);
  });

  test(`Messwerte: ein gescheiterter Aufruf zählt einmal als ${vorgang} mit Ergebnis fehler`, async () => {
    const name = `gescheitert_${vorgang}`;
    const kunde = await angemeldeterKunde(name, starterBestand(name));
    await nachbau.bestelle({ ...wegZu(name), ...FEHLER_VON_STRIPE });
    assert.deepEqual(await gezaehlteAufrufe(kunde, vorgang), [{ anbieter: "stripe", vorgang, ergebnis: "fehler", wert: 1 }]);
  });
}

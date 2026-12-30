import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { halteBisZurFrist } from "../gemeinsam/nachbau.js";
import {
  FOLGEPERIODE,
  PERIODE,
  VORPERIODE,
  kennungenVon,
  kopieVon,
  mitEingerichteterKarte,
  offeneRechnungVon,
  proMitVorgemerktemStarter,
  ueberfaelligerBestand,
} from "../gemeinsam/stripe-bestand.js";

const UEBERNEHMEN = "/api/self-service/billing/payment-method/confirm";
const STAND = "/api/self-service/billing/subscription";
const UEBERSICHT = "/api/self-service/state";

const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const LAEUFT_NOCH = Object.freeze({ status: 200, body: { status: "processing" } });
const ABGELEHNT = Object.freeze({ status: 402, body: { error: "payment_failed" } });
const NICHT_ANGEKUENDIGT = Object.freeze({ status: 409, body: { error: "amount_not_announced" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const ZAHLUNGSFRIST_MS = 30_000;
const LANGE_ZAHLUNG_MS = 15_000;

const EINE_RECHNUNG = 594;
const BEIDE_RECHNUNGEN = 1188;

const { nachbau, angemeldeterKunde, beiStripe, protokoll, zahlungZu } = await starteHermesMitNachbau({ after });

const RECHNUNGEN_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices" });
const RECHNUNG_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices/{invoice}" });
const bezahlweg = (rechnung) => ({ methode: "POST", pfad: `/v1/invoices/${rechnung}/pay` });

const aktuelleVon = (name) => kennungenVon(name).rechnung;
const aeltereVon = (name) => `in_aelter_${name}`;
const aeltereRechnung = (name, felder) => offeneRechnungVon(name, { id: aeltereVon(name), created: VORPERIODE.beginn, ...felder });
const zweiOffene = (name) => ({ rechnungen: [offeneRechnungVon(name), aeltereRechnung(name)] });
const ausgang = (rechnung, zahlung) => ({ zahlungsausgaenge: [{ id: rechnung, zahlung }] });

const kundeMitSchulden = (name, bestand, kopie) =>
  angemeldeterKunde(name, mitEingerichteterKarte(name, ueberfaelligerBestand(name, bestand)), kopieVon(name, { zustand: "zahlung_offen", ...kopie }));
const uebernimm = (kunde, name, announcedCents = EINE_RECHNUNG) => kunde.sende(UEBERNEHMEN, { body: { setupIntentId: kennungenVon(name).einrichtung, announcedCents } });

async function lies(kunde, pfad) {
  const { status, body } = await kunde.hole(pfad);
  assert.equal(status, 200, `GET ${pfad} antwortet dem Kunden, Antwort: ${JSON.stringify(body)}`);
  return body;
}

async function standVon(kunde) {
  const { subscription, paymentMethod } = await lies(kunde, STAND);
  const uebersicht = (await lies(kunde, UEBERSICHT)).subscription.zustand;
  return { zustand: subscription.zustand, uebersicht, karte: paymentMethod.last4 };
}

const AKTIV = Object.freeze({ zustand: "aktiv", uebersicht: "aktiv", karte: "5555" });
const NOCH_OFFEN = Object.freeze({ zustand: "zahlung_offen", uebersicht: "zahlung_offen", karte: "5555" });
const NOCH_OFFEN_MIT_ALTER_KARTE = Object.freeze({ ...NOCH_OFFEN, karte: "4242" });

async function rechnungenVon(name) {
  const { rechnungen } = await beiStripe(name);
  return Object.fromEntries(rechnungen.map(({ id, status }) => [id, status]));
}

async function abgebucht(name) {
  const bezahlt = (await beiStripe(name)).rechnungen.filter(({ amount_paid: betrag }) => betrag > 0);
  const buchungen = await Promise.all(bezahlt.map(async ({ id, amount_paid: cent }) => [id, { cent, mit: (await zahlungZu(id)).payment_method }]));
  return Object.fromEntries(buchungen);
}

const mitNeuerKarte = (name) => ({ cent: EINE_RECHNUNG, mit: kennungenVon(name).neueKarte });

function schreibtMit(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  const bisher = protokoll.length;
  return () => [...zeilen, ...protokoll.slice(bisher)];
}

for (const status of ["past_due", "unpaid"]) {
  test(`Zahlung offen (${status}), neue Karte: die offene Rechnung ist sofort damit bezahlt, und der Kunde ist wieder aktiv`, async () => {
    const kunde = await kundeMitSchulden(status, { abo: { status } });

    assert.deepEqual(await uebernimm(kunde, status), ERLEDIGT);
    assert.deepEqual(await abgebucht(status), { [aktuelleVon(status)]: mitNeuerKarte(status) });
    assert.deepEqual(await standVon(kunde), AKTIV);
  });
}

test("Zahlung offen, der Kunde hinterlegt Klarna: die offene Rechnung ist sofort damit bezahlt, und er ist wieder aktiv", async () => {
  const kunde = await kundeMitSchulden("klarna", ausgang(aktuelleVon("klarna"), "klarna"));

  assert.deepEqual(await uebernimm(kunde, "klarna"), ERLEDIGT);

  assert.deepEqual(await abgebucht("klarna"), { [aktuelleVon("klarna")]: mitNeuerKarte("klarna") });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Zwei Rechnungen sind offen, die neue Karte bezahlt nur die ältere: 402, die zweite bleibt offen; nach dem Aufladen bezahlt derselbe Auftrag nur noch sie", async () => {
  const [name, aktuelle, aeltere] = ["abgelehnt", aktuelleVon("abgelehnt"), aeltereVon("abgelehnt")];
  const kunde = await kundeMitSchulden(name, { ...zweiOffene(name), ...ausgang(aktuelle, "abgelehnt") });

  assert.deepEqual(await uebernimm(kunde, name, BEIDE_RECHNUNGEN), ABGELEHNT);
  assert.deepEqual(await abgebucht(name), { [aeltere]: mitNeuerKarte(name) });
  assert.deepEqual(await rechnungenVon(name), { [aeltere]: "paid", [aktuelle]: "open" });
  assert.deepEqual(await standVon(kunde), NOCH_OFFEN);

  await nachbau.legeStripeBestandAn(ausgang(aktuelle, "gelingt"));
  assert.deepEqual(await uebernimm(kunde, name, BEIDE_RECHNUNGEN), ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aeltere]: mitNeuerKarte(name), [aktuelle]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Zwei Rechnungen sind offen, die Bank verlangt für die ältere eine Freigabe: der Kunde bekommt die Angaben dafür, die zweite bleibt unberührt; nach der Freigabe bezahlt derselbe Auftrag sie", async () => {
  const [name, aktuelle, aeltere] = ["freigabe", aktuelleVon("freigabe"), aeltereVon("freigabe")];
  const kunde = await kundeMitSchulden(name, { ...zweiOffene(name), ...ausgang(aeltere, "freigabe") });

  const antwort = await uebernimm(kunde, name, BEIDE_RECHNUNGEN);
  const { client_secret: clientSecret } = await zahlungZu(aeltere);
  assert.deepEqual(antwort, { status: 200, body: { status: "requires_action", clientSecret } });
  assert.deepEqual(await abgebucht(name), {});
  assert.deepEqual(await standVon(kunde), NOCH_OFFEN);

  await nachbau.schliesseZahlungAb(clientSecret);
  assert.deepEqual(await uebernimm(kunde, name, BEIDE_RECHNUNGEN), ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aeltere]: mitNeuerKarte(name), [aktuelle]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

for (const zahlung of ["abgelehnt", "freigabe", "laeuft"]) {
  test(`Offene Rechnung bezahlen (${zahlung}): das clientSecret der Zahlung steht in keinem Protokoll`, async (t) => {
    const name = `geheim_${zahlung}`;
    const kunde = await kundeMitSchulden(name, ausgang(aktuelleVon(name), zahlung));
    const mitgeschrieben = schreibtMit(t);

    await uebernimm(kunde, name);

    const { client_secret: clientSecret } = await zahlungZu(aktuelleVon(name));
    assert.deepEqual(mitgeschrieben().filter((zeile) => zeile.includes(clientSecret)), []);
  });
}

test("Die Zahlung läuft noch, etwa eine Lastschrift: „processing“ statt Erfolg, auch beim zweiten Klick; ist das Geld da, ist der Kunde mit einer Zahlung aktiv", async () => {
  const kunde = await kundeMitSchulden("laeuft", ausgang(aktuelleVon("laeuft"), "laeuft"));

  assert.deepEqual(await uebernimm(kunde, "laeuft"), LAEUFT_NOCH);
  assert.deepEqual(await uebernimm(kunde, "laeuft"), LAEUFT_NOCH);
  assert.deepEqual(await standVon(kunde), NOCH_OFFEN);

  await nachbau.schliesseZahlungAb((await zahlungZu(aktuelleVon("laeuft"))).client_secret);
  assert.deepEqual(await uebernimm(kunde, "laeuft"), ERLEDIGT);
  assert.deepEqual(await abgebucht("laeuft"), { [aktuelleVon("laeuft")]: mitNeuerKarte("laeuft") });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Doppelklick und danach noch ein Klick: jede Antwort meldet Erfolg, die Rechnung ist einmal bezahlt", async () => {
  const kunde = await kundeMitSchulden("doppelklick");

  assert.deepEqual(await Promise.all([uebernimm(kunde, "doppelklick"), uebernimm(kunde, "doppelklick")]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await uebernimm(kunde, "doppelklick"), ERLEDIGT);
  assert.deepEqual(await abgebucht("doppelklick"), { [aktuelleVon("doppelklick")]: mitNeuerKarte("doppelklick") });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

async function waehrendDesBezahlens(t, { kunde, name, geschieht }) {
  const weg = bezahlweg(aeltereVon(name));
  const angehalten = await nachbau.bestelle({ ...weg, ausbleibt: true });
  const antwort = uebernimm(kunde, name, BEIDE_RECHNUNGEN);
  await nachbau.warteAufAnfragen(t, weg);
  await geschieht();
  await nachbau.nimmZurueck(angehalten);
  return antwort;
}

test("Stripe zieht die ältere von zwei offenen Rechnungen selbst mit der alten Karte ein, während Hermes sie bezahlen will: Erfolg, jede ist einmal bezahlt", ZEITGRENZE, async (t) => {
  const name = "selbst_eingezogen";
  const { kunde: customer, karte } = kennungenVon(name);
  const alteKarte = { id: karte, type: "card", card: { brand: "visa", last4: "4242" }, customer };
  const kunde = await kundeMitSchulden(name, { ...zweiOffene(name), zahlungsmittel: [alteKarte] });

  const antwort = await waehrendDesBezahlens(t, {
    kunde,
    name,
    geschieht: () => nachbau.beauftrageStripe(bezahlweg(aeltereVon(name)).pfad, { payment_method: karte }),
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aeltereVon(name)]: { cent: EINE_RECHNUNG, mit: karte }, [aktuelleVon(name)]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Jemand storniert bei Stripe die ältere von zwei offenen Rechnungen, während Hermes sie bezahlen will: Erfolg, bezahlt ist nur die aktuelle", ZEITGRENZE, async (t) => {
  const name = "storniert";
  const kunde = await kundeMitSchulden(name, zweiOffene(name));

  const antwort = await waehrendDesBezahlens(t, { kunde, name, geschieht: () => nachbau.beauftrageStripe(`/v1/invoices/${aeltereVon(name)}/void`) });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await rechnungenVon(name), { [aeltereVon(name)]: "void", [aktuelleVon(name)]: "paid" });
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Während Hermes die neue Karte hinterlegt, wird eine zweite Rechnung fällig: Hermes bucht sie nicht ab, denn der Kunde kennt sie nicht", ZEITGRENZE, async (t) => {
  const name = "neu_faellig";
  const kunde = await kundeMitSchulden(name);
  const weg = { methode: "POST", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` };
  const angehalten = await nachbau.bestelle({ ...weg, feld: "default_payment_method", ausbleibt: true });

  const antwort = uebernimm(kunde, name);
  await nachbau.warteAufAnfragen(t, weg);
  await nachbau.legeStripeBestandAn({ rechnungen: [aeltereRechnung(name)] });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
  assert.equal((await rechnungenVon(name))[aeltereVon(name)], "open");
});

test("Neben Rechnungen, die nicht zum laufenden Abo gehören: abgebucht wird genau, was der Stand vorher als fällig (dueCents) nennt, die übrigen bleiben, wie sie waren", async () => {
  const name = "nur_eigene";
  const vomFrueherenAbo = { type: "subscription_details", subscription_details: { subscription: "sub_frueher" } };
  await nachbau.legeStripeBestandAn({ rechnungen: [offeneRechnungVon("fremder_schuldner", { parent: { type: "subscription_details", subscription_details: { subscription: kennungenVon(name).abo } } })] });
  const kunde = await kundeMitSchulden(name, {
    rechnungen: [
      ...zweiOffene(name).rechnungen,
      aeltereRechnung(name, { id: "in_frueheres_abo", parent: vomFrueherenAbo }),
      aeltereRechnung(name, { id: "in_ohne_abo", parent: null }),
      aeltereRechnung(name, { id: "in_uneinbringlich", status: "uncollectible" }),
      aeltereRechnung(name, { id: "in_storniert", status: "void" }),
    ],
  });
  const { invoices } = await lies(kunde, STAND);
  const faellig = invoices.map(({ dueCents }) => dueCents).filter((cent) => cent !== null);
  assert.deepEqual(faellig, [EINE_RECHNUNG, EINE_RECHNUNG]);

  assert.deepEqual(await uebernimm(kunde, name, BEIDE_RECHNUNGEN), ERLEDIGT);
  assert.deepEqual(await rechnungenVon(name), {
    [aktuelleVon(name)]: "paid",
    [aeltereVon(name)]: "paid",
    in_frueheres_abo: "open",
    in_ohne_abo: "open",
    in_uneinbringlich: "uncollectible",
    in_storniert: "void",
  });
  assert.deepEqual(await rechnungenVon("fremder_schuldner"), { [aktuelleVon("fremder_schuldner")]: "open" });
});

test("Dazu ist die Rechnung eines Wechsels zu Pro unbezahlt: sie zählt nicht zum fälligen Betrag und wird storniert, bezahlt wird nur die Monatsrechnung", async () => {
  const [name, wechsel, monat] = ["mit_wechsel", aktuelleVon("mit_wechsel"), aeltereVon("mit_wechsel")];
  const kunde = await kundeMitSchulden(name, { ...zweiOffene(name), abo: { pending_update: { expires_at: FOLGEPERIODE.beginn } } });

  assert.deepEqual(await uebernimm(kunde, name, EINE_RECHNUNG), ERLEDIGT);
  assert.deepEqual(await rechnungenVon(name), { [wechsel]: "void", [monat]: "paid" });
  assert.deepEqual(await abgebucht(name), { [monat]: mitNeuerKarte(name) });
});

test("Pro mit offener Zahlung, Starter ist vorgemerkt, neue Karte: die Rechnung ist bezahlt, und Starter bleibt vorgemerkt", async () => {
  const name = "vorgemerkt";
  const bestand = { ...proMitVorgemerktemStarter(name, { status: "past_due", latest_invoice: aktuelleVon(name) }), rechnungen: [offeneRechnungVon(name)] };
  const kunde = await angemeldeterKunde(name, mitEingerichteterKarte(name, bestand), kopieVon(name, { planSlug: "business", zustand: "zahlung_offen" }));

  assert.deepEqual(await uebernimm(kunde, name), ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
  const { planSlug, scheduledChange } = (await lies(kunde, STAND)).subscription;
  assert.deepEqual({ planSlug, scheduledChange }, { planSlug: "business", scheduledChange: { planSlug: "starter", at: PERIODE.ende } });
});

test("Dem Kunden wurde ein Cent zu wenig genannt: 409, bei Stripe bleibt alles, wie es war, auch die alte Karte; erst der Auftrag mit dem vollen Betrag bucht ab", async () => {
  const kunde = await kundeMitSchulden("zu_wenig");
  const vorher = await beiStripe("zu_wenig");

  assert.deepEqual(await uebernimm(kunde, "zu_wenig", EINE_RECHNUNG - 1), NICHT_ANGEKUENDIGT);
  assert.deepEqual(await beiStripe("zu_wenig"), vorher);
  assert.deepEqual(await standVon(kunde), NOCH_OFFEN_MIT_ALTER_KARTE);

  assert.deepEqual(await uebernimm(kunde, "zu_wenig", EINE_RECHNUNG), ERLEDIGT);
  assert.deepEqual(await abgebucht("zu_wenig"), { [aktuelleVon("zu_wenig")]: mitNeuerKarte("zu_wenig") });
});

for (const { fall, name, ausfall, zahlung = "gelingt", danach } of [
  { fall: "nennt die offenen Rechnungen nicht: 502, es gilt noch die alte Karte", name: "ausfall_liste", ausfall: RECHNUNGEN_LESEN, danach: NOCH_OFFEN_MIT_ALTER_KARTE },
  { fall: "bezahlt die Rechnung nicht: 502, die neue Karte ist hinterlegt", name: "ausfall_bezahlen", ausfall: bezahlweg(aktuelleVon("ausfall_bezahlen")), danach: NOCH_OFFEN },
  { fall: "nennt den Ausgang einer abgelehnten Zahlung nicht: 502, die neue Karte ist hinterlegt", name: "ausfall_nachlesen", ausfall: RECHNUNG_LESEN, zahlung: "abgelehnt", danach: NOCH_OFFEN },
]) {
  test(`Stripe ${fall}, die Rechnung bleibt offen, und ein neuer Klick bezahlt sie einmal`, async () => {
    const kunde = await kundeMitSchulden(name, ausgang(aktuelleVon(name), zahlung));
    await nachbau.bestelle({ ...ausfall, ...FEHLER_VON_STRIPE });

    assert.deepEqual(await uebernimm(kunde, name), NICHT_VERFUEGBAR);
    assert.deepEqual(await rechnungenVon(name), { [aktuelleVon(name)]: "open" });
    assert.deepEqual(await standVon(kunde), danach);

    await nachbau.legeStripeBestandAn(ausgang(aktuelleVon(name), "gelingt"));
    assert.deepEqual(await uebernimm(kunde, name), ERLEDIGT);
    assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
    assert.deepEqual(await standVon(kunde), AKTIV);
  });
}

test("Stripe bucht ab, aber die Antwort kommt nicht an: nach 30 Sekunden 502, der nächste Klick meldet Erfolg ohne zweite Zahlung", ZEITGRENZE, async (t) => {
  const name = "antwort_verloren";
  const kunde = await kundeMitSchulden(name);

  const { antwort } = await halteBisZurFrist(t, nachbau, {
    weg: bezahlweg(aktuelleVon(name)),
    stoerung: { wirkt: "sofort" },
    fristMs: ZAHLUNGSFRIST_MS,
    anfrage: () => uebernimm(kunde, name),
  });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) }, "Stripe hat schon abgebucht");
  assert.deepEqual(await uebernimm(kunde, name), ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
  assert.deepEqual(await standVon(kunde), AKTIV);
});

test("Die Zahlung dauert bei Stripe 15 Sekunden: Hermes wartet und meldet Erfolg", ZEITGRENZE, async (t) => {
  const name = "lange_zahlung";
  const kunde = await kundeMitSchulden(name);
  const weg = bezahlweg(aktuelleVon(name));
  steuereTestUhr({ art: "anhalten" });
  const angehalten = await nachbau.bestelle({ ...weg, ausbleibt: true });

  const antwort = uebernimm(kunde, name);
  await nachbau.warteAufAnfragen(t, weg);
  steuereTestUhr({ art: "vorstellen", ms: LANGE_ZAHLUNG_MS });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await abgebucht(name), { [aktuelleVon(name)]: mitNeuerKarte(name) });
});

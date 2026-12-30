import assert from "node:assert/strict";
import { after, test } from "node:test";

import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { legeStripeBestandAn, sendeStripeBestand, sendeZahlungsabschluss, starteNachbau } from "../gemeinsam/nachbau.js";
import { PERIODE, PRO, STARTER, aboVon, kennungenVon, starterBestand, wechselvorschauVon } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const FREMDER_ZUGANG = Object.freeze({ authorization: "Bearer falsch" });

const nachbau = await starteNachbau({ after });

async function frage(pfad, { felder, schluessel } = {}) {
  const headers = { ...ZUGANGS_KOPF, ...(schluessel && { "idempotency-key": schluessel }) };
  const antwort = await nachbau.hole(pfad, { headers, ...(felder && { method: "POST", body: new URLSearchParams(felder) }) });
  return { status: antwort.status, body: await antwort.json() };
}

async function verlange(pfad, optionen) {
  const { status, body } = await frage(pfad, optionen);
  assert.equal(status, 200, `${pfad} antwortet 200, bekam: ${JSON.stringify(body)}`);
  return body;
}

const aboPfad = (name) => `/v1/subscriptions/${kennungenVon(name).abo}`;
const rechnungMitZahlung = (id) => verlange(`/v1/invoices/${id}?expand[]=payments.data.payment.payment_intent`);
async function zahlungZu(id) {
  const { payments } = await rechnungMitZahlung(id);
  const [{ payment }] = payments.data;
  return payment.payment_intent;
}
const schliesseAb = async (clientSecret, kopf) => (await sendeZahlungsabschluss(nachbau, { client_secret: clientSecret }, kopf)).status;

async function wechselrechnungen(name) {
  const { kunde, rechnung } = kennungenVon(name);
  const { data } = await verlange(`/v1/invoices?customer=${kunde}`);
  return data.filter(({ id }) => id !== rechnung);
}

async function legeStarterAn(name, zahlung, felder) {
  await legeStripeBestandAn(nachbau, starterBestand(name, { abos: [aboVon(name, felder)], wechselvorschauen: [wechselvorschauVon(name, { zahlung })] }));
  const { items } = await verlange(aboPfad(name));
  return items.data[0].id;
}

const aufPro = (posten, felder) => ({
  "items[0][id]": posten,
  "items[0][price]": PRO.id,
  billing_cycle_anchor: "now",
  proration_behavior: "none",
  payment_behavior: "pending_if_incomplete",
  ...felder,
});

const abzugVon = (cents) => ({
  "add_invoice_items[0][price_data][product]": STARTER.product,
  "add_invoice_items[0][price_data][currency]": "eur",
  "add_invoice_items[0][price_data][unit_amount]": String(-cents),
  "add_invoice_items[0][price_data][tax_behavior]": "inclusive",
  "add_invoice_items[0][quantity]": "1",
  "add_invoice_items[0][discountable]": "false",
});
const einenMonatSpaeter = (beginn) => {
  const ziel = new Date(beginn * 1000);
  const tag = ziel.getUTCDate();
  ziel.setUTCMonth(ziel.getUTCMonth() + 1);
  if (ziel.getUTCDate() !== tag) ziel.setUTCDate(0);
  return ziel.getTime() / 1000;
};

async function wechsleZuPro(name, zahlung) {
  const posten = await legeStarterAn(name, zahlung);
  return verlange(aboPfad(name), { felder: aufPro(posten) });
}

test("Tarifwechsel, die Zahlung gelingt: Pro ersetzt Starter am selben Posten, die Rechnung über den vorgegebenen Betrag ist bezahlt, und ab jetzt läuft ein neuer Monat", async () => {
  const posten = await legeStarterAn("gelingt", "gelingt");
  const vorher = Math.floor(jetztMs() / 1000);
  const { items, pending_update: wartet, latest_invoice: letzte, billing_cycle_anchor: anker } = await verlange(aboPfad("gelingt"), { felder: aufPro(posten) });

  assert.deepEqual(items.data.map(({ id, price }) => [id, price.id]), [[posten, PRO.id]]);
  assert.equal(wartet, null);
  const { status, total, amount_paid: bezahlt, amount_remaining: offen } = await rechnungMitZahlung(letzte);
  assert.deepEqual({ status, total, bezahlt, offen }, { status: "paid", total: 397, bezahlt: 297, offen: 0 });
  const [{ current_period_start: beginn, current_period_end: ende }] = items.data;
  assert.ok(beginn >= vorher && beginn <= jetztMs() / 1000, `der Monat beginnt jetzt, bekam: ${beginn}`);
  assert.deepEqual({ anker, ende }, { anker: beginn, ende: einenMonatSpaeter(beginn) });
});

test("Tarifwechsel mit Abzug und ohne vorgegebenen Betrag: die Rechnung nennt den vollen Preis des neuen Tarifs und den Abzug, bezahlt ist der Unterschied", async () => {
  const name = "mit_abzug";
  await legeStripeBestandAn(nachbau, starterBestand(name, { wechselvorschauen: [{ id: kennungenVon(name).abo, price: PRO.id }] }));
  const { items } = await verlange(aboPfad(name));

  const { latest_invoice: letzte } = await verlange(aboPfad(name), { felder: aufPro(items.data[0].id, abzugVon(250)) });

  const { amount_paid: bezahlt, lines } = await rechnungMitZahlung(letzte);
  assert.deepEqual({ bezahlt, zeilen: lines.data.map(({ amount }) => amount) }, { bezahlt: 749, zeilen: [999, -250] });
});

test("Tarifwechsel eines zum Monatsende gekündigten Abos: die Kündigung gilt jetzt zum Ende des neuen Monats", async () => {
  const posten = await legeStarterAn("gekuendigt", "gelingt", { cancel_at_period_end: true, cancel_at: PERIODE.ende, canceled_at: PERIODE.beginn });
  const { items, cancel_at_period_end: zumEnde, cancel_at: endetAm } = await verlange(aboPfad("gekuendigt"), { felder: aufPro(posten) });
  assert.deepEqual({ zumEnde, endetAm }, { zumEnde: true, endetAm: items.data[0].current_period_end });
});

for (const { fall, zahlung, beiStripe } of [
  { fall: "die Karte ist abgelehnt", zahlung: "abgelehnt", beiStripe: "requires_payment_method" },
  { fall: "die Bank verlangt eine Freigabe", zahlung: "freigabe", beiStripe: "requires_action" },
  { fall: "die Zahlung läuft noch", zahlung: "laeuft", beiStripe: "processing" },
  { fall: "Klarna wartet auf eine Bestätigung mit Rückkehradresse", zahlung: "klarna", beiStripe: "requires_confirmation" },
]) {
  test(`Tarifwechsel, ${fall}: Starter bleibt, der Wechsel wartet am Abo, die Rechnung ist offen und ihre Zahlung steht auf ${beiStripe}`, async () => {
    const { items, pending_update: wartet, latest_invoice: letzte } = await wechsleZuPro(zahlung, zahlung);

    assert.deepEqual(items.data.map(({ price, current_period_end: ende }) => [price.id, ende]), [[STARTER.id, PERIODE.ende]]);
    assert.deepEqual(wartet.subscription_items.map(({ price }) => price.id), [PRO.id]);
    const { status, amount_remaining: offen } = await rechnungMitZahlung(letzte);
    assert.deepEqual({ status, offen, zahlung: (await zahlungZu(letzte)).status }, { status: "open", offen: 297, zahlung: beiStripe });
  });
}

for (const { fall, zahlung } of [
  { fall: "Der Kunde gibt die Zahlung bei seiner Bank frei", zahlung: "freigabe" },
  { fall: "Eine laufende Zahlung geht ein", zahlung: "laeuft" },
]) {
  test(`${fall}: die Rechnung ist bezahlt, und das Abo steht auf Pro; ein zweites Mal geht es nicht`, async () => {
    const name = `abschluss_${zahlung}`;
    const { latest_invoice: letzte } = await wechsleZuPro(name, zahlung);
    const { client_secret: clientSecret } = await zahlungZu(letzte);

    assert.equal(await schliesseAb(clientSecret), 200);

    const { items, pending_update: wartet } = await verlange(aboPfad(name));
    assert.deepEqual({ preise: items.data.map(({ price }) => price.id), wartet }, { preise: [PRO.id], wartet: null });
    assert.deepEqual((await wechselrechnungen(name)).map(({ status, amount_paid: bezahlt }) => ({ status, bezahlt })), [{ status: "paid", bezahlt: 297 }]);
    assert.equal(await schliesseAb(clientSecret), 400);
  });
}

test("Eine Zahlung abschließen, die es nicht gibt: 404", async () => {
  assert.equal(await schliesseAb("pi_gibt_es_nicht_secret"), 404);
});

for (const { fall, name, kopf } of [
  { fall: "ohne Zugang", name: "ohne_zugang", kopf: {} },
  { fall: "mit falschem Zugang", name: "falscher_zugang", kopf: FREMDER_ZUGANG },
]) {
  test(`Eine Zahlung ${fall} abschließen: 401, und die Rechnung bleibt offen`, async () => {
    const { latest_invoice: letzte } = await wechsleZuPro(name, "freigabe");
    assert.equal(await schliesseAb((await zahlungZu(letzte)).client_secret, kopf), 401);
    assert.equal((await rechnungMitZahlung(letzte)).status, "open");
  });
}

test("Ein neuer Tarifwechsel ersetzt den wartenden: dessen Rechnung ist storniert und lässt sich nicht mehr freigeben", async () => {
  const { latest_invoice: erste, items } = await wechsleZuPro("ersetzt", "freigabe");
  const { client_secret: alteFreigabe } = await zahlungZu(erste);

  const { latest_invoice: zweite } = await verlange(aboPfad("ersetzt"), { felder: aufPro(items.data[0].id, abzugVon(100)) });

  assert.equal((await rechnungMitZahlung(erste)).status, "void");
  assert.equal((await rechnungMitZahlung(zweite)).status, "open");
  assert.equal(await schliesseAb(alteFreigabe), 400);
});

test("Rechnung eines wartenden Tarifwechsels stornieren: auch ihre Zahlung ist abgebrochen", async () => {
  const { latest_invoice: letzte } = await wechsleZuPro("storno", "freigabe");
  await verlange(`/v1/invoices/${letzte}/void`, { felder: {} });
  assert.equal((await zahlungZu(letzte)).status, "canceled");
});

test("Solange die Zahlung läuft, lässt sich ihre Rechnung nicht stornieren: 400, und sie bleibt offen", async () => {
  const { latest_invoice: letzte } = await wechsleZuPro("storno_zu_frueh", "laeuft");
  assert.equal((await frage(`/v1/invoices/${letzte}/void`, { felder: {} })).status, 400);
  assert.equal((await rechnungMitZahlung(letzte)).status, "open");
});

for (const { fall, name, abo, felder } of [
  { fall: "für den Preis kein Betrag vorgegeben ist", name: "anderer_preis", felder: { "items[0][price]": STARTER.id } },
  { fall: "der Posten nicht zum Abo gehört", name: "fremder_posten", felder: { "items[0][id]": "si_fremd" } },
  { fall: "der alte Monat weiterlaufen soll", name: "alter_monat", felder: { billing_cycle_anchor: "unchanged" } },
  { fall: "Stripe zusätzlich nach Tagen verrechnen soll", name: "teilbetraege", felder: { proration_behavior: "always_invoice" } },
  { fall: "statt eines Abzugs ein Aufschlag kommt", name: "aufschlag", felder: { ...abzugVon(100), "add_invoice_items[0][price_data][unit_amount]": "100" } },
  { fall: "der Abzug kein Produkt nennt", name: "ohne_produkt", felder: { "add_invoice_items[0][price_data][unit_amount]": "-100" } },
  { fall: "auf den Abzug noch Steuer käme", name: "steuer_obendrauf", felder: { ...abzugVon(100), "add_invoice_items[0][price_data][tax_behavior]": "exclusive" } },
  { fall: "ein Gutschein den Abzug kleiner machen könnte", name: "abzug_rabattiert", felder: { ...abzugVon(100), "add_invoice_items[0][discountable]": "true" } },
  { fall: "der Abzug doppelt zählen soll", name: "abzug_doppelt", felder: { ...abzugVon(100), "add_invoice_items[0][quantity]": "2" } },
  { fall: "Pro auch ohne Zahlung gelten soll", name: "ohne_zahlung", felder: { payment_behavior: "allow_incomplete" } },
  { fall: "der Auftrag zugleich ein Merkmal setzt", name: "mit_merkmal", felder: { "metadata[pro_auftrag]": "5:laufend" } },
  { fall: "das Abo beendet ist", name: "beendet", abo: { status: "canceled", ended_at: PERIODE.beginn }, felder: {} },
]) {
  test(`Tarifwechsel: 400, keine Rechnung, und das Abo bleibt, wie es war, wenn ${fall}`, async () => {
    const posten = await legeStarterAn(name, "gelingt", abo);
    const vorher = await verlange(aboPfad(name));
    assert.equal((await frage(aboPfad(name), { felder: aufPro(posten, felder) })).status, 400);
    assert.deepEqual(await verlange(aboPfad(name)), vorher);
    assert.deepEqual(await wechselrechnungen(name), []);
  });
}

test("Derselbe Auftrag zweimal mit demselben Idempotency-Key: beide Male dieselbe Antwort, eine Rechnung", async () => {
  const posten = await legeStarterAn("zweimal", "gelingt");
  const auftrag = { felder: aufPro(posten), schluessel: "schluessel-zweimal" };
  const erste = await verlange(aboPfad("zweimal"), auftrag);
  assert.deepEqual(await verlange(aboPfad("zweimal"), auftrag), erste);
  assert.equal((await wechselrechnungen("zweimal")).length, 1);
});

test("Derselbe Auftrag zweimal ohne Idempotency-Key: Stripe führt beide aus und stellt zwei Rechnungen", async () => {
  const posten = await legeStarterAn("ohne_schluessel", "gelingt");
  await verlange(aboPfad("ohne_schluessel"), { felder: aufPro(posten) });
  await verlange(aboPfad("ohne_schluessel"), { felder: aufPro(posten) });
  assert.equal((await wechselrechnungen("ohne_schluessel")).length, 2);
});

test("Derselbe Idempotency-Key für einen anderen Auftrag: 400 idempotency_error, und es bleibt bei einer Rechnung", async () => {
  const posten = await legeStarterAn("anderer_auftrag", "gelingt");
  await verlange(aboPfad("anderer_auftrag"), { felder: aufPro(posten), schluessel: "schluessel-anderer" });

  const { status, body } = await frage(aboPfad("anderer_auftrag"), { felder: aufPro(posten, abzugVon(100)), schluessel: "schluessel-anderer" });

  assert.deepEqual({ status, type: body.error.type }, { status: 400, type: "idempotency_error" });
  assert.equal((await wechselrechnungen("anderer_auftrag")).length, 1);
});

test("Die Antwort auf den ersten Auftrag ging verloren, derselbe Idempotency-Key bringt sie beim zweiten Mal, ohne zweite Rechnung", async () => {
  const posten = await legeStarterAn("verloren", "gelingt");
  await nachbau.bestelle({ methode: "POST", pfad: aboPfad("verloren"), status: 500, wirkt: "sofort" });
  const auftrag = { method: "POST", headers: { ...ZUGANGS_KOPF, "idempotency-key": "schluessel-verloren" }, body: new URLSearchParams(aufPro(posten)) };
  assert.equal((await nachbau.hole(aboPfad("verloren"), auftrag)).status, 500);

  const { items, latest_invoice: letzte } = await verlange(aboPfad("verloren"), { felder: aufPro(posten), schluessel: "schluessel-verloren" });

  assert.deepEqual(items.data.map(({ price }) => price.id), [PRO.id]);
  assert.deepEqual((await wechselrechnungen("verloren")).map(({ id }) => id), [letzte]);
});

test("Eine Rechnung zeigt ihre Zahlungen nur, wenn die Anfrage sie mit expand verlangt", async () => {
  const { latest_invoice: letzte } = await wechsleZuPro("ohne_expand", "gelingt");
  assert.equal((await verlange(`/v1/invoices/${letzte}`)).payments, undefined);
});

test("Eine Rechnung lesen, die es bei Stripe nicht gibt: 404", async () => {
  assert.equal((await frage("/v1/invoices/in_gibt_es_nicht")).status, 404);
});

test("Ein unbekannter Ausgang der Zahlung im Anfangsbestand: 400, und nichts ist angelegt", async () => {
  const bestand = starterBestand("unbekannt", { wechselvorschauen: [wechselvorschauVon("unbekannt", { zahlung: "vielleicht" })] });
  assert.equal((await sendeStripeBestand(nachbau, bestand)).status, 400);
  assert.equal((await frage(aboPfad("unbekannt"))).status, 404);
});

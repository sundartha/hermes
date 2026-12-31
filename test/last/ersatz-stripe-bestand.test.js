import assert from "node:assert/strict";
import { after, test } from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { sendeStripeBestand, starteNachbau } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER, aboVon, kennungenVon, rechnungVon, starterBestand, wechselvorschauVon } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const VORMONAT = 1764547200;

const nachbau = await starteNachbau({ after });

async function frage(pfad, felder) {
  const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF, ...(felder && { method: "POST", body: new URLSearchParams(felder) }) });
  return { status: antwort.status, body: await antwort.json() };
}

async function lies(pfad, felder) {
  const { status, body } = await frage(pfad, felder);
  assert.equal(status, 200, `${pfad} antwortet 200, bekam: ${JSON.stringify(body)}`);
  return body;
}

const kennungen = ({ data }) => data.map(({ id }) => id);

for (const { fall, kopf, name } of [
  { fall: "Ohne Zugang", kopf: {}, name: "ohne_zugang" },
  { fall: "Mit falschem Zugang", kopf: { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }, name: "falscher_zugang" },
]) {
  test(`${fall} legt niemand einen Stripe-Bestand an: 401, und das Abo gibt es nicht`, async () => {
    const antwort = await sendeStripeBestand(nachbau, starterBestand(name), kopf);
    await antwort.arrayBuffer();
    assert.equal(antwort.status, 401);
    assert.equal((await frage(`/v1/subscriptions/${kennungenVon(name).abo}`)).status, 404);
  });
}

test("Ein Abo nennt Zeitplan, Zahlungsmittel und Kunde als Kennung und zeigt sie ganz, wenn die Anfrage expand verlangt", async () => {
  const { abo, karte, kunde, zeitplan } = kennungenVon("expand");
  const phase = ({ beginn, ende }) => ({ start_date: beginn, end_date: ende, items: [{ price: STARTER.id, quantity: 1 }] });
  await nachbau.legeStripeBestandAn(
    starterBestand("expand", {
      kunden: [{ id: kunde, invoice_settings: { default_payment_method: karte } }],
      abos: [aboVon("expand", { schedule: zeitplan })],
      zeitplaene: [{ id: zeitplan, customer: kunde, subscription: abo, phases: [phase(PERIODE), phase(FOLGEPERIODE)] }],
    }),
  );

  const knapp = await lies(`/v1/subscriptions/${abo}`);
  assert.deepEqual([knapp.schedule, knapp.default_payment_method, knapp.customer], [zeitplan, karte, kunde]);

  const { schedule, default_payment_method: amAbo, customer } = await lies(
    `/v1/subscriptions/${abo}?expand[]=schedule&expand[]=default_payment_method&expand[]=customer.invoice_settings.default_payment_method`,
  );
  assert.deepEqual(schedule.phases.map(({ start_date, items }) => [start_date, items[0].price]), [
    [PERIODE.beginn, STARTER.id],
    [FOLGEPERIODE.beginn, STARTER.id],
  ]);
  const { default_payment_method: amKunden } = customer.invoice_settings;
  assert.deepEqual([amAbo.id, amAbo.card.last4], [karte, "4242"]);
  assert.deepEqual([amKunden.id, amKunden.card.last4], [karte, "4242"]);
});

test("Die Liste der Kassen nennt das Abo als Kennung und zeigt es mit Kunde und Zahlungsmittel ganz, wenn die Anfrage expand verlangt; eine offene Kasse hat noch keines", async () => {
  const felder = { mode: "subscription", ui_mode: "elements", "line_items[0][price]": STARTER.id };
  const { id } = await nachbau.beauftrageStripe("/v1/checkout/sessions", felder);
  const { customer: kunde, subscription: abo } = await nachbau.bezahleKasse({ kasse: id, email: "kaeufer@expand.invalid", address: { country: "CA" } });
  const { id: offene } = await nachbau.beauftrageStripe("/v1/checkout/sessions", { ...felder, customer: kunde });
  const kassen = `/v1/checkout/sessions?customer=${kunde}`;
  const aboJeKasse = ({ data }) => Object.fromEntries(data.map((kasse) => [kasse.id, kasse.subscription]));

  assert.deepEqual(aboJeKasse(await lies(kassen)), { [id]: abo, [offene]: null });

  const ganz = aboJeKasse(await lies(`${kassen}&expand[]=data.subscription&expand[]=data.subscription.customer&expand[]=data.subscription.default_payment_method`));
  assert.equal(ganz[offene], null);
  const { id: kennung, status, items, customer, default_payment_method: karte } = ganz[id];
  const [posten] = items?.data ?? [];
  assert.deepEqual(
    { kennung, status, preis: posten?.price.id, kunde: customer?.id, land: customer?.address.country, karte: karte?.type },
    { kennung: abo, status: "active", preis: STARTER.id, kunde, land: "CA", karte: "card" },
  );
});

for (const { fall, filter, erwartet } of [
  { fall: "ohne status fehlt das beendete", filter: "", erwartet: ["sub_liste"] },
  { fall: "mit status=all stehen beide da", filter: "&status=all", erwartet: ["sub_beendet", "sub_liste"] },
  { fall: "mit status=canceled nur das beendete", filter: "&status=canceled", erwartet: ["sub_beendet"] },
]) {
  test(`Liste der Abos eines Kunden, ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(starterBestand("liste", { abos: [aboVon("liste"), aboVon("liste", { id: "sub_beendet", status: "canceled" })] }));
    assert.deepEqual(kennungen(await lies(`/v1/subscriptions?customer=cus_liste${filter}`)).sort(), erwartet);
  });
}

const RECHNUNGEN = [
  rechnungVon("filter", { id: "in_alt", created: VORMONAT }),
  rechnungVon("filter", { id: "in_offen", status: "open", amount_remaining: 594 }),
  rechnungVon("filter", { id: "in_anderes_abo", created: VORMONAT - 1, status: "open", parent: { type: "subscription_details", subscription_details: { subscription: "sub_frueher" } } }),
  rechnungVon("fremd"),
];

for (const { fall, filter, erwartet } of [
  { fall: "alle des Kunden, die neueste zuerst", filter: "customer=cus_filter", erwartet: ["in_offen", "in_alt", "in_anderes_abo"] },
  { fall: "nur eines Abos", filter: "customer=cus_filter&subscription=sub_filter", erwartet: ["in_offen", "in_alt"] },
  { fall: "nur offene eines Abos", filter: "customer=cus_filter&subscription=sub_filter&status=open", erwartet: ["in_offen"] },
]) {
  test(`Liste der Rechnungen, ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(starterBestand("filter", { rechnungen: RECHNUNGEN }));
    assert.deepEqual(kennungen(await lies(`/v1/invoices?${filter}`)), erwartet);
  });
}

for (const { fall, name, steuer, erwartet } of [
  { fall: "mit automatischer Steuer 594 Cent", name: "mit_steuer", steuer: true, erwartet: 594 },
  { fall: "ohne automatische Steuer 499 Cent", name: "ohne_steuer", steuer: false, erwartet: 499 },
]) {
  test(`Nächste Rechnung eines Abos zu 499 Cent, ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(starterBestand(name, { abos: [aboVon(name, { automatic_tax: { enabled: steuer } })] }));
    const { amount_due, currency } = await lies("/v1/invoices/create_preview", { subscription: kennungenVon(name).abo });
    assert.deepEqual({ amount_due, currency }, { amount_due: erwartet, currency: "eur" });
  });
}

const ABGELEHNT = Object.freeze({ status: 400, betrag: undefined });
const MIT_BETRAG = Object.freeze({ status: 200, betrag: 594 });

for (const { fall, name, status, amAbo = null, beimKunden = null, amEnde, erwartet } of [
  { fall: "Testphase ohne Zahlungsmittel, danach Pause: 400", name: "test_pause", status: "trialing", amEnde: "pause", erwartet: ABGELEHNT },
  { fall: "Testphase ohne Zahlungsmittel, danach Kündigung: 400", name: "test_kuendigung", status: "trialing", amEnde: "cancel", erwartet: ABGELEHNT },
  { fall: "Testphase ohne Zahlungsmittel, danach Rechnung: 594 Cent", name: "test_rechnung", status: "trialing", amEnde: "create_invoice", erwartet: MIT_BETRAG },
  { fall: "Testphase mit Karte am Abo: 594 Cent", name: "test_karte_abo", status: "trialing", amAbo: "pm_test_karte_abo", amEnde: "pause", erwartet: MIT_BETRAG },
  { fall: "Testphase mit Karte nur beim Kunden: 594 Cent", name: "test_karte_kunde", status: "trialing", beimKunden: "pm_test_karte_kunde", amEnde: "pause", erwartet: MIT_BETRAG },
  { fall: "Testphase vorbei, ohne Zahlungsmittel: 594 Cent", name: "test_vorbei", status: "active", amEnde: "pause", erwartet: MIT_BETRAG },
]) {
  test(`Nächste Rechnung wie bei Stripe, ${fall}`, async () => {
    const { kunde, abo } = kennungenVon(name);
    await nachbau.legeStripeBestandAn(
      starterBestand(name, {
        kunden: [{ id: kunde, invoice_settings: { default_payment_method: beimKunden } }],
        abos: [aboVon(name, { status, default_payment_method: amAbo, trial_settings: { end_behavior: { missing_payment_method: amEnde } } })],
      }),
    );
    const antwort = await frage("/v1/invoices/create_preview", { subscription: abo });
    assert.deepEqual({ status: antwort.status, betrag: antwort.body.amount_due }, erwartet);
  });
}

async function wechselAnfrage(name) {
  await nachbau.legeStripeBestandAn(starterBestand(name, { wechselvorschauen: [wechselvorschauVon(name)] }));
  const { abo } = kennungenVon(name);
  const { items } = await lies(`/v1/subscriptions/${abo}`);
  return {
    subscription: abo,
    "subscription_details[items][0][id]": items.data[0].id,
    "subscription_details[items][0][price]": PRO.id,
    "subscription_details[billing_cycle_anchor]": "now",
    "subscription_details[proration_behavior]": "none",
    "invoice_items[0][unit_amount]": "-100",
    "invoice_items[0][currency]": "eur",
    "invoice_items[0][tax_behavior]": "inclusive",
    "invoice_items[0][discountable]": "false",
  };
}

test("Vorschau eines Tarifwechsels: der Nachbau nennt den vorgegebenen Betrag, und seine Zeilen sind der volle Monat und der Abzug, die zusammen die Summe ergeben", async () => {
  const { total, amount_due, currency, lines } = await lies("/v1/invoices/create_preview", await wechselAnfrage("wechsel"));
  assert.deepEqual({ total, amount_due, currency, weitere: lines.has_more }, { total: 397, amount_due: 297, currency: "eur", weitere: false });
  assert.deepEqual(lines.data.map(({ amount, parent }) => ({ amount, art: parent.type })), [
    { amount: 497, art: "subscription_item_details" },
    { amount: -100, art: "invoice_item_details" },
  ]);
});

for (const { fall, name, geaendert } of [
  { fall: "für diesen Preis kein Betrag vorgegeben ist", name: "anderer_preis", geaendert: { "subscription_details[items][0][price]": STARTER.id } },
  { fall: "der Posten nicht zum Abo gehört", name: "fremder_posten", geaendert: { "subscription_details[items][0][id]": "si_fremd" } },
  { fall: "der alte Monat weiterlaufen soll", name: "alter_monat", geaendert: { "subscription_details[billing_cycle_anchor]": "unchanged" } },
  { fall: "Stripe zusätzlich nach Tagen verrechnen soll", name: "teilbetraege", geaendert: { "subscription_details[proration_behavior]": "always_invoice" } },
  { fall: "statt eines Abzugs ein Aufschlag kommt", name: "aufschlag", geaendert: { "invoice_items[0][unit_amount]": "100" } },
  { fall: "auf den Abzug noch Steuer käme", name: "steuer_obendrauf", geaendert: { "invoice_items[0][tax_behavior]": "exclusive" } },
  { fall: "ein Gutschein den Abzug kleiner machen könnte", name: "abzug_rabattiert", geaendert: { "invoice_items[0][discountable]": "true" } },
]) {
  test(`Vorschau eines Tarifwechsels: der Nachbau antwortet 400 statt eines falschen Betrags, wenn ${fall}`, async () => {
    const anfrage = await wechselAnfrage(name);
    const { status } = await frage("/v1/invoices/create_preview", { ...anfrage, ...geaendert });
    assert.equal(status, 400);
  });
}

for (const { fall, name, bestand } of [
  { fall: "ein Abo ohne Posten", name: "ohne_posten", bestand: { abos: [{ id: "sub_ohne_posten", customer: "cus_ohne_posten" }] } },
  { fall: "ein Abo mit leerer Postenliste", name: "leere_posten", bestand: { abos: [aboVon("leere_posten", { items: { data: [] } })] } },
  { fall: "ein Zeitplan ohne Phasen", name: "ohne_phasen", bestand: { zeitplaene: [{ id: "sub_sched_ohne_phasen", subscription: "sub_ohne_phasen" }] } },
]) {
  test(`Ein Stripe-Bestand, in dem ${fall} steht: 400, und nichts davon ist angelegt`, async () => {
    const antwort = await sendeStripeBestand(nachbau, starterBestand(name, bestand));
    assert.equal(antwort.status, 400, `bekam: ${await antwort.text()}`);
    assert.equal((await frage(`/v1/payment_methods/${kennungenVon(name).karte}`)).status, 404);
  });
}

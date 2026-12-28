import assert from "node:assert/strict";
import { after, test } from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { sendeStripeBestand, starteNachbau } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, PERIODE, STARTER, aboVon, kennungenVon, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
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

test("Die Vorschau eines Tarifwechsels lehnt der Nachbau mit 400 ab, statt den Betrag der nächsten Rechnung zu nennen", async () => {
  await nachbau.legeStripeBestandAn(starterBestand("wechsel"));
  const { status } = await frage("/v1/invoices/create_preview", {
    subscription: "sub_wechsel",
    "subscription_details[items][0][price]": "price_pro_nachbau",
  });
  assert.equal(status, 400);
});

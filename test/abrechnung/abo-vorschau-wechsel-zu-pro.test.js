import assert from "node:assert/strict";
import { after, test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { schweigeBisZurFrist } from "../gemeinsam/nachbau.js";
import { kontingentAus } from "../helpers/freie-minuten.js";
import { PERIODE, PLUS, PRO, STARTER, aboVon, kennungenVon, monatszeile, postenZu, rechnungVon, starterBestand, wechselvorschauVon } from "../gemeinsam/stripe-bestand.js";

const VORSCHAU_AUF_PRO = "/api/self-service/billing/subscription/upgrade-preview";
const BEI_STRIPE = Object.freeze({ methode: "POST", pfad: "/v1/invoices/create_preview" });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const STRIPE_FRIST_MS = 10_000;
const MS_JE_S = 1000;

const { nachbau, angemeldeterKunde, angemeldeterBesucher, legeAnrufAn, weiteresHermes } = await starteHermesMitNachbau({ after });

const HALBER_MONAT_S = 15 * 86_400;
const starterZurMonatsmitte = (name, jetzt, { preis = STARTER, ...vorschau } = {}) => {
  const periode = { beginn: jetzt - HALBER_MONAT_S, ende: jetzt + HALBER_MONAT_S };
  return starterVorDemWechsel(name, {
    abos: [aboVon(name, { items: postenZu(preis, periode) })],
    rechnungen: [rechnungVon(name, { lines: { object: "list", has_more: false, url: "/v1/invoices", data: [monatszeile(preis.unit_amount, periode)] } })],
    ...vorschau,
  });
};
const starterVorDemWechsel = (name, bestand) => starterBestand(name, { wechselvorschauen: [wechselvorschauVon(name)], ...bestand });
const proAbo = (name, felder) => aboVon(name, { items: { data: [{ price: PRO.id, current_period_start: PERIODE.beginn, current_period_end: PERIODE.ende }] }, ...felder });

function haltUhrKurzVorDerNaechstenSekundeAn() {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: MS_JE_S - (jetztMs() % MS_JE_S) + 900 });
  return (jetztMs() - 900) / MS_JE_S;
}

async function vorschauAnfragenSeit(bisher) {
  const anfragen = await nachbau.anfragen(BEI_STRIPE);
  return anfragen.slice(bisher.length).map(({ inhalt }) => new URLSearchParams(inhalt));
}

test("Vorschau auf Pro: der Starter-Kunde sieht den Betrag, den Stripe heute abbucht, und den Abzug für den halben Monat, der ihm noch bleibt; Stripe rechnet mit genau diesem Abzug", async () => {
  const jetzt = haltUhrKurzVorDerNaechstenSekundeAn();
  const kunde = await angemeldeterKunde("erfolg", starterZurMonatsmitte("erfolg", jetzt));
  const bisher = await nachbau.anfragen(BEI_STRIPE);

  assert.deepEqual(await kunde.hole(VORSCHAU_AUF_PRO), { status: 200, body: { amountCents: 297, creditCents: 250, currency: "eur", prorationDate: jetzt } });
  const abzuege = (await vorschauAnfragenSeit(bisher)).map((felder) => felder.get("invoice_items[0][unit_amount]"));
  assert.deepEqual(abzuege, ["-250"]);
});

const STARTER_MITTEL = Object.freeze({ ...STARTER, id: "price_starter_mittel_nachbau", unit_amount: 999 });
const TAG_S = 86_400;
const alsIso = (sekunden) => new Date(sekunden * MS_JE_S).toISOString();

for (const { name, preis, fall, creditCents } of [
  { name: "gutschrift_mittel", preis: STARTER_MITTEL, fall: "9,99 € für 25 Minuten bezahlt, 5 davon übrig", creditCents: 200 },
  { name: "gutschrift_alt", preis: STARTER, fall: "4,99 € für 30 Minuten bezahlt, 10 davon übrig", creditCents: 166 },
]) {
  test(`Vorschau auf Pro nach 20 gebuchten Minuten zur Monatsmitte: ${fall}, das ergibt ${creditCents} Cent Abzug`, async () => {
    const starterPreise = `price_starter_neu_nachbau,${STARTER_MITTEL.id},${STARTER.id}`;
    const hermes = await weiteresHermes({
      stripeStarterPriceId: starterPreise,
      minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "20,25,30", MINUTEN_PRO: "120", STRIPE_STARTER_PRICE_ID: starterPreise }),
    });
    const jetzt = haltUhrKurzVorDerNaechstenSekundeAn();
    const kunde = await angemeldeterKunde(name, starterZurMonatsmitte(name, jetzt, { preis, preise: [STARTER, STARTER_MITTEL, PLUS, PRO] }));
    const abgehoben = jetzt - TAG_S;
    await legeAnrufAn({ id: `call_${name}`, tenantId: mandantVon(name), direction: "outbound", startedAt: alsIso(abgehoben), answeredAt: alsIso(abgehoben), endedAt: alsIso(abgehoben + 20 * 60), minutenfaktor: 1 });

    const { status, body } = await kunde.hole(VORSCHAU_AUF_PRO, hermes);
    assert.deepEqual({ status, creditCents: body.creditCents }, { status: 200, creditCents });
  });
}

test("Stripe meldet bei der Vorschau auf Pro einen Fehler: der Kunde bekommt 502 billing_unavailable ohne den Text von Stripe", async () => {
  const kunde = await angemeldeterKunde("ausfall", starterVorDemWechsel("ausfall"));
  await nachbau.bestelle({ ...BEI_STRIPE, status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });

  assert.deepEqual(await kunde.hole(VORSCHAU_AUF_PRO), NICHT_VERFUEGBAR);
});

test("Stripe antwortet auf die Vorschau auf Pro nicht: nach 10 Sekunden bekommt der Kunde 502 billing_unavailable, der nächste Aufruf zeigt den Betrag", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("schweigen", starterVorDemWechsel("schweigen"));

  const antwort = await schweigeBisZurFrist(t, nachbau, { weg: BEI_STRIPE, fristMs: STRIPE_FRIST_MS, anfrage: () => kunde.hole(VORSCHAU_AUF_PRO) });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  const { status, body } = await kunde.hole(VORSCHAU_AUF_PRO);
  assert.deepEqual({ status, betrag: body.amountCents }, { status: 200, betrag: 297 }, "sobald Stripe antwortet, kommt der Betrag");
});

test("Noch nie gekauft: keine Vorschau auf Pro, sondern 409 no_customer", async () => {
  const besucher = await angemeldeterBesucher("nie_gekauft");
  assert.deepEqual(await besucher.hole(VORSCHAU_AUF_PRO), { status: 409, body: { error: "no_customer" } });
});

for (const { fall, name, abos, error } of [
  { fall: "Abo beendet", name: "beendet", abos: [aboVon("beendet", { status: "canceled", ended_at: PERIODE.beginn })], error: "no_subscription" },
  { fall: "Zwei laufende Abos", name: "zwei", abos: [aboVon("zwei"), proAbo("zwei", { id: "sub_zwei_pro" })], error: "subscription_unclear" },
  { fall: "Schon Pro", name: "schon_pro", abos: [proAbo("schon_pro")], error: "upgrade_not_possible" },
]) {
  test(`${fall}: keine Vorschau auf Pro, sondern 409 ${error}`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name, { abos }));
    assert.deepEqual(await kunde.hole(VORSCHAU_AUF_PRO), { status: 409, body: { error } });
  });
}

test("Fremde Kennungen, Preise und Zeitpunkte in der Anfrage ändern die Vorschau auf Pro nicht: Stripe rechnet mit dem eigenen Abo und jetzt", async () => {
  const fremd = kennungenVon("fremd");
  await nachbau.legeStripeBestandAn(starterVorDemWechsel("fremd", { wechselvorschauen: [wechselvorschauVon("fremd", { total: 111, amount_due: 111 })] }));
  const jetzt = haltUhrKurzVorDerNaechstenSekundeAn();
  const kunde = await angemeldeterKunde("eigen", starterZurMonatsmitte("eigen", jetzt));
  const bisher = (await nachbau.anfragen()).length;

  const angaben = new URLSearchParams({
    customer: fremd.kunde,
    customerId: fremd.kunde,
    subscription: fremd.abo,
    subscriptionId: fremd.abo,
    price: "price_fremd",
    prorationDate: String(PERIODE.ende - 1),
    creditCents: "499",
  });
  assert.deepEqual(await kunde.hole(`${VORSCHAU_AUF_PRO}?${angaben}`), { status: 200, body: { amountCents: 297, creditCents: 250, currency: "eur", prorationDate: jetzt } });

  const gefragt = (await nachbau.anfragen()).slice(bisher).map(({ pfad, abfrage, inhalt }) => `${pfad}?${abfrage} ${inhalt}`);
  assert.deepEqual(gefragt.filter((anfrage) => anfrage.includes("fremd")), []);
});

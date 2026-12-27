import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { schweigeBisZurFrist } from "../gemeinsam/nachbau.js";
import { PERIODE, kennungenVon, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";

const STAND = "/api/self-service/billing/subscription";
const VORMONAT = 1764547200;
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const STRIPE_FRIST_MS = 10_000;
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });

const { nachbau, angemeldeterKunde, holeOhneAnmeldung } = await starteHermesMitNachbau({ after });

const aboLesen = (name) => ({ methode: "GET", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });

async function beiStripe(name) {
  const { kunde, abo } = kennungenVon(name);
  const lies = async (pfad) => {
    const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF });
    const text = await antwort.text();
    assert.equal(antwort.status, 200, `bei Stripe ist GET ${pfad} lesbar, bekam: ${text}`);
    return JSON.parse(text);
  };
  return { abo: await lies(`/v1/subscriptions/${abo}`), rechnungen: await lies(`/v1/invoices?customer=${kunde}`) };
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

test("Stripe meldet einen Fehler: der Kunde bekommt 502 billing_unavailable ohne den Text von Stripe", async () => {
  const kunde = await angemeldeterKunde("ausfall", starterBestand("ausfall"));
  await nachbau.bestelle({ ...aboLesen("ausfall"), status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });

  assert.deepEqual(await kunde.hole(STAND), NICHT_VERFUEGBAR);
});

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

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

import { config } from "../../src/config.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const EREIGNISLISTE = Object.freeze({ methode: "GET", pfad: "/v1/events" });
const ALLE_ZEITPLAENE = ["abgleich", "abgleich-nummern", "contract-end", "konto-loeschen", "kundenmail", "kundenwunsch", "session-aufbewahrung", "stripe-offen", "widerruf"];

async function verdrahte({ store, runner }) {
  const geplant = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: webLoginBasisKonfiguration("https://api.workos.test"),
    store,
    audit: () => {},
    provision: async () => ({}),
    zeitplan: { plane: async (name) => geplant.push(name) },
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
  return { zeitplaeneAnmelden, geplant };
}

test("Wartet der erste Abgleich noch auf Stripe, sind die Zeitpläne schon angemeldet, und das Abwarten der offenen Arbeit endet erst nach der Antwort", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  Object.assign(config.billing, { stripeApiBase: nachbau.url, stripeSecretKey: nachbau.umgebungFuerHermes.STRIPE_SECRET_KEY });
  const gehalten = await nachbau.bestelle({ ...EREIGNISLISTE, ausbleibt: true });
  steuereTestUhr({ art: "anhalten" });
  const { zeitplaeneAnmelden, geplant } = await verdrahte(await makePgTestStore());

  await zeitplaeneAnmelden();
  await nachbau.warteAufAnfragen(t, EREIGNISLISTE);
  assert.deepEqual(geplant.toSorted(), ALLE_ZEITPLAENE);

  let stand = "wartet auf Stripe";
  const abgewartet = offeneArbeitAbwarten().then(() => {
    stand = "abgewartet";
  });
  await nachbau.status();
  assert.equal(stand, "wartet auf Stripe", "Stripe hat noch nicht geantwortet, der erste Abgleich läuft also noch");

  await nachbau.nimmZurueck(gehalten);
  await abgewartet;
});

test("Scheitert der erste Lauf für das Vertragsende, steht das einmal mit seinem Kennzeichen im Protokoll, und alle Zeitpläne sind angemeldet", ZEITGRENZE, async () => {
  const { store, runner } = await makePgTestStore();
  store.tenantsPendingContractEndCleanup = async () => {
    throw new Error("verbindung weg");
  };
  const { zeitplaeneAnmelden, geplant } = await verdrahte({ store, runner });
  const fehler = mock.method(console, "error", () => {});
  try {
    await zeitplaeneAnmelden();
    await bisDatenbankRuhig(runner);
    const zeilen = fehler.mock.calls.map(({ arguments: teile }) => teile.join(" "));
    assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("[contract-end]")), ["[contract-end] verbindung weg"]);
    assert.deepEqual(geplant.toSorted(), ALLE_ZEITPLAENE);
  } finally {
    fehler.mock.restore();
  }
});

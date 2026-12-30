import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { runOffeneKundenLauf, verarbeiteKunde } from "../../src/billing/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const MINUTE_MS = 60_000;
const STUNDE_MS = 3_600_000;

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
const { stripeAbgleich } = speicher;

beforeEach(async () => {
  steuereTestUhr({ art: "anhalten" });
  await db.query("DELETE FROM stripe_kunde_abgleich");
});

const scheitertBeiStripe = (kunde) =>
  verarbeiteKunde({ store: speicher, mandantFuerStripeKunde: async () => Promise.reject(new Error("Stripe nicht erreichbar")) }, kunde);

async function minutenlauf() {
  const alarme = [];
  steuereTestUhr({ art: "vorstellen", ms: MINUTE_MS });
  await runOffeneKundenLauf({
    stripeAbgleich,
    reiheEin: scheitertBeiStripe,
    alarm: async ({ meldezeile }) => {
      alarme.push(meldezeile);
      return true;
    },
  });
  return alarme;
}

test("Ein Kunde scheitert am geöffneten Speicher des Servers fünfmal: Der Betreiber bekommt beim nächsten Minutenlauf einen Alarm und beim übernächsten keinen weiteren", async () => {
  await stripeAbgleich.melde("cus_scheitert");
  for (let versuch = 0; versuch < 5; versuch += 1) await scheitertBeiStripe("cus_scheitert");

  const ersterLauf = await minutenlauf();
  const zweiterLauf = await minutenlauf();

  assert.deepEqual({ ersterLauf: ersterLauf.length, zweiterLauf: zweiterLauf.length }, { ersterLauf: 1, zweiterLauf: 0 });
});

test("Am geöffneten Speicher des Servers ist ein Kunde seit 25 Stunden erledigt und einer seit 23: Nach dem Minutenlauf ist nur noch der zweite vermerkt", async () => {
  const vor = (stunden) => new Date(jetztMs() - stunden * STUNDE_MS).toISOString();
  await stripeAbgleich.erledige("cus_seit_25_stunden", { gelesenAm: vor(25) });
  await stripeAbgleich.erledige("cus_seit_23_stunden", { gelesenAm: vor(23) });

  await minutenlauf();

  const { rows } = await db.query("SELECT kunde FROM stripe_kunde_abgleich");
  assert.deepEqual(rows.map(({ kunde }) => kunde), ["cus_seit_23_stunden"]);
});

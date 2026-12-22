import { test } from "node:test";
import assert from "node:assert/strict";
import { makePriceDriftWatch } from "../../src/billing/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";

const MELDUNGEN = ["meldeBetreiberNotiz", "meldeVollBefund"];

function aufbau(ohne) {
  const meldungen = { meldeBetreiberNotiz: async () => {}, meldeVollBefund: async () => {} };
  delete meldungen[ohne];
  return {
    store: {},
    config: withConfigNamespaces({ paymentEnabled: false, priceDriftMinIntervalMs: 0 }),
    audit: () => {},
    messaging: null,
    mailer: null,
    lesePreis: async () => ({}),
    ...meldungen,
  };
}

for (const fehlt of MELDUNGEN) {
  test(`Preisdrift-Wache: fehlt beim Aufbau ${fehlt}, bricht makePriceDriftWatch mit einem Fehler ab, statt beim ersten Befund still keine Meldung zu senden`, () => {
    assert.throws(
      () => makePriceDriftWatch(aufbau(fehlt)),
      (fehler) => fehler instanceof Error && fehler.message.includes(fehlt),
      `ohne ${fehlt} darf die Preisdrift-Wache nicht entstehen; der Fehler nennt ${fehlt}`,
    );
  });
}

test("Preisdrift-Wache: mit beiden Meldefunktionen entsteht die Wache mit runPriceDriftSweep und runBootProbe", () => {
  const wache = makePriceDriftWatch(aufbau(undefined));
  assert.equal(typeof wache.runPriceDriftSweep, "function");
  assert.equal(typeof wache.runBootProbe, "function");
});

const STARTER_PRICE = "price_starter";
const BUSINESS_PRICE = "price_business";
const T0 = Date.parse("2026-09-11T00:00:00.000Z");

async function wacheMitAttrappen({ preise }) {
  const { store } = await makePgTestStore();
  const gerufen = { meldeBetreiberNotiz: [], meldeVollBefund: [] };
  const wache = makePriceDriftWatch({
    store,
    config: withConfigNamespaces({
      paymentEnabled: true,
      priceDriftMinIntervalMs: 86_400_000,
      priceDriftUnknownEscalateAfter: 3,
      stripeStarterPriceId: STARTER_PRICE,
      stripeBusinessPriceId: BUSINESS_PRICE,
    }),
    audit: () => {},
    messaging: null,
    mailer: null,
    lesePreis: async (priceId) => preise[priceId],
    meldeBetreiberNotiz: async (args) => {
      gerufen.meldeBetreiberNotiz.push(args.bucket);
    },
    meldeVollBefund: async (args) => {
      gerufen.meldeVollBefund.push(args.bucket);
    },
  });
  return { wache, gerufen };
}

async function zurZeit(t, lauf) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  try {
    await lauf();
  } finally {
    t.mock.timers.reset();
  }
}

test("Preisdrift-Wache: eine Preisabweichung geht an die übergebene meldeVollBefund", async (t) => {
  const { wache, gerufen } = await wacheMitAttrappen({
    preise: {
      [STARTER_PRICE]: { unitAmountCents: 1, currency: "eur" },
      [BUSINESS_PRICE]: { unitAmountCents: 999, currency: "eur" },
    },
  });
  await zurZeit(t, () => wache.runPriceDriftSweep());
  assert.deepEqual(gerufen.meldeVollBefund, ["price-drift:starter"], "die Abweichung von starter meldet die übergebene Funktion, nicht eine importierte");
  assert.deepEqual(gerufen.meldeBetreiberNotiz, []);
});

test("Preisdrift-Wache: ein unlesbarer Preis geht beim ersten Lauf an die übergebene meldeBetreiberNotiz", async (t) => {
  const { wache, gerufen } = await wacheMitAttrappen({
    preise: { [STARTER_PRICE]: null, [BUSINESS_PRICE]: { unitAmountCents: 999, currency: "eur" } },
  });
  await zurZeit(t, () => wache.runPriceDriftSweep());
  assert.deepEqual(gerufen.meldeBetreiberNotiz, ["price-drift:unbekannt:1"], "der erste Lauf ohne Urteil meldet die übergebene Funktion als Notiz");
  assert.deepEqual(gerufen.meldeVollBefund, []);
});

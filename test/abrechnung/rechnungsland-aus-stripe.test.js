import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { aboGemeldet, kaufGemeldet, stripeKunde } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { legeMandantAn } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const MANDANT = "t_rechnungsland";
const KUNDE = "cus_rechnungsland";
const BERLIN = Object.freeze({ country: "DE", timezone: "Europe/Berlin" });
const LAND_SQL = "SELECT country, timezone FROM tenant WHERE id = $1";

async function landVon(hermes, mandant = MANDANT) {
  const { rows } = await hermes.db.query(LAND_SQL, [mandant]);
  return { ...rows[0] };
}

async function kundeAusDeutschland(hermes) {
  await legeMandantAn(hermes.store, MANDANT, { status: "suspended", ...BERLIN, stripeCustomerId: KUNDE });
}

function kaufBeiStripe(hermes, kundeBeiStripe) {
  return hermes.anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PREIS.starter, email: "kunde@rechnungsland.test", metadata: {}, kundeBeiStripe });
}

async function neuesAboGemeldet(hermes, kundeBeiStripe, { vorher = async () => {} } = {}) {
  await kundeAusDeutschland(hermes);
  await vorher();
  const kauf = kaufBeiStripe(hermes, kundeBeiStripe);
  assert.equal((await hermes.stripeMeldet(aboGemeldet(kauf))).status, HTTP_OK);
  return kauf;
}

test("Kunde gibt bei Stripe die Rechnungsadresse in Kanada an: sein Land ist danach CA mit Zeitzone Toronto, und zwar schon, als die Nummer bestellt wird", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    await neuesAboGemeldet(hermes, stripeKunde(KUNDE, { country: "CA", postal_code: "M5V 2T6" }));

    assert.deepEqual(await landVon(hermes), { country: "CA", timezone: "America/Toronto" }, "das Land kommt aus der Rechnungsadresse bei Stripe");
    assert.deepEqual(
      hermes.landBeimBestellen,
      [{ mandant: MANDANT, country: "CA", timezone: "America/Toronto" }],
      "die Nummer wird genau einmal bestellt, und beim Bestellen steht schon das Rechnungsland am Kunden",
    );
  });
});

test("Stripe liefert das Rechnungsland klein geschrieben (fr): gespeichert wird FR mit Zeitzone Paris", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    await neuesAboGemeldet(hermes, stripeKunde(KUNDE, { country: "fr" }));

    assert.deepEqual(await landVon(hermes), { country: "FR", timezone: "Europe/Paris" });
    assert.deepEqual(hermes.bestellt, [MANDANT], "die Nummer wird bestellt");
  });
});

const OHNE_BRAUCHBARES_LAND = [
  ["ohne Rechnungsadresse", stripeKunde(KUNDE, null)],
  ["mit Adresse ohne Land", stripeKunde(KUNDE, { line1: "Hauptstraße 1", city: "Berlin" })],
  ["mit ausgeschriebenem Land statt Ländercode (Canada)", stripeKunde(KUNDE, { country: "Canada" })],
  ["und Stripe klappt den Kunden nicht auf (nur die Kennung cus_…)", null],
];

for (const [fall, kundeBeiStripe] of OHNE_BRAUCHBARES_LAND) {
  test(`Neues Abo, Stripe-Kunde ${fall}: Land und Zeitzone bleiben DE / Europe/Berlin, und die Nummer wird wie bisher bestellt`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await neuesAboGemeldet(hermes, kundeBeiStripe);

      assert.deepEqual(await landVon(hermes), BERLIN, "ohne brauchbares Rechnungsland bleibt das gespeicherte Land");
      assert.deepEqual(hermes.bestellt, [MANDANT], "die Nummer wird trotzdem bestellt");
    });
  });
}

const NUMMER_DES_KUNDEN = [
  ["aktiv", "active", BERLIN],
  ["angefordert, aber noch nicht fertig", "provisioning", BERLIN],
  ["freigegeben", "released", { country: "CA", timezone: "America/Toronto" }],
  ["fehlgeschlagen", "failed", { country: "CA", timezone: "America/Toronto" }],
];

for (const [fall, status, landDanach] of NUMMER_DES_KUNDEN) {
  test(`Kunde aus DE hat schon eine Nummer (${fall}) und schließt ein neues Abo mit Rechnungsland CA ab: sein Land ist danach ${landDanach.country} / ${landDanach.timezone}`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const nummer = { id: `num_rechnungsland_${status}`, tenantId: MANDANT, e164: "+4930123456", status, country: "DE" };
      await neuesAboGemeldet(hermes, stripeKunde(KUNDE, { country: "CA" }), { vorher: () => nummerEinfuegen(hermes.db, nummer) });

      assert.deepEqual(await landVon(hermes), landDanach, "das Rechnungsland zählt nur, solange der Kunde keine Nummer hat, die er noch hält oder die gerade gekauft wird");
      for (const bestellung of hermes.landBeimBestellen) {
        assert.deepEqual({ country: bestellung.country, timezone: bestellung.timezone }, landDanach, "beim Bestellen steht dasselbe Land am Kunden");
      }
    });
  });
}

test("Bestandskunde ändert später bei Stripe seine Rechnungsadresse auf US: weder die nächste Stripe-Meldung noch der stündliche Abgleich ändern sein Land", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = await neuesAboGemeldet(hermes, stripeKunde(KUNDE, null));
    assert.deepEqual(await landVon(hermes), BERLIN, "Ausgangslage: Abo bekannt, Land DE");

    const { stripe } = hermes.anbieter;
    Object.assign(stripe.kunden.find(({ id }) => id === KUNDE), { address: { country: "US" } });
    assert.equal((await hermes.stripeMeldet(aboGemeldet(kauf))).status, HTTP_OK);
    assert.deepEqual(await landVon(hermes), BERLIN, "eine weitere Meldung zum selben Abo ändert das Land nicht");

    await hermes.stuendlicherLauf();
    assert.deepEqual(await landVon(hermes), BERLIN, "der stündliche Abgleich ändert das Land nicht");
  });
});

test("Kauf ohne Konto mit Rechnungsland CA bei PROVISIONING_COUNTRY=DE: der neue Mandant hat Land CA, nicht den Standardwert", ZEITGRENZE, async (t) => {
  await mitHermes(
    t,
    async (hermes) => {
      const kauf = hermes.anbieter.stripe.kaufAnlegen({
        kunde: KUNDE,
        preis: PREIS.starter,
        email: "kaeufer@rechnungsland.test",
        kundeBeiStripe: stripeKunde(KUNDE, { country: "CA" }),
      });

      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);

      const [mandant] = (await hermes.bestand()).mandanten.filter((zeile) => zeile.stripe_customer_id === KUNDE);
      assert.ok(mandant, "der Kauf legt einen Mandanten an");
      assert.deepEqual({ country: mandant.country, timezone: mandant.timezone }, { country: "CA", timezone: "America/Toronto" });
      assert.deepEqual(hermes.landBeimBestellen, [{ mandant: mandant.id, country: "CA", timezone: "America/Toronto" }], "die Nummer wird mit dem Land CA bestellt");
    },
    { provisioningCountry: "DE" },
  );
});

test("Hermes fragt die Abos bei Stripe mit aufgeklapptem Kunden und weiterhin mit aufgeklappter Zahlungsart ab", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    await neuesAboGemeldet(hermes, stripeKunde(KUNDE, { country: "CA" }));

    const { stripe } = hermes.anbieter;
    const abfragen = stripe.aboAbfragen.filter((abfrage) => abfrage.get("customer") === KUNDE);
    assert.ok(abfragen.length > 0, "Hermes liest die Abos des Kunden bei Stripe");
    for (const abfrage of abfragen) {
      assert.deepEqual(abfrage.getAll("expand[]").sort(), ["data.customer", "data.default_payment_method"]);
    }
  });
});

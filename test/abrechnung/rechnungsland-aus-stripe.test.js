import assert from "node:assert/strict";
import { after, test } from "node:test";

import { NUMMER_BESTELLT, mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { STARTER, kennungenVon, starterBestand } from "../gemeinsam/stripe-bestand.js";

const ANGENOMMEN = Object.freeze({ status: 200 });
const DEUTSCHLAND = Object.freeze({ country: "DE", timezone: "Europe/Berlin" });
const KANADA = Object.freeze({ country: "CA", timezone: "America/Toronto" });

const bestellungen = [];
const hermes = await starteHermesMitNachbau({ after }, {
  provision: async (mandant) => {
    bestellungen.push({ mandant, ...(await hermes.landVon(mandant)) });
    return NUMMER_BESTELLT;
  },
});
const { nachbau, sql, gesperrterKunde, landVon, legeNummerAn, meldeAboAenderung, stelleZu, stripeEreignis } = hermes;

const mitAdresse = (name, address) => ({ kunden: [{ id: kennungenVon(name).kunde, address }] });

async function kundeAusDeutschland(name, address) {
  await gesperrterKunde(name, starterBestand(name, mitAdresse(name, address)));
  await sql("UPDATE tenant SET country = $2, timezone = $3 WHERE id = $1", [mandantVon(name), DEUTSCHLAND.country, DEUTSCHLAND.timezone]);
}

const bestellungenFuer = (mandant) => bestellungen.filter((bestellung) => bestellung.mandant === mandant);

test("Neues Abo mit Rechnungsadresse in Kanada: der Kunde aus Deutschland hat danach Land CA mit Zeitzone Toronto, und zwar schon, als seine Nummer bestellt wird", async () => {
  await kundeAusDeutschland("kanada", { country: "CA", postal_code: "M5V 2T6" });

  assert.deepEqual(await meldeAboAenderung("kanada"), ANGENOMMEN);
  assert.deepEqual(await landVon(mandantVon("kanada")), KANADA);
  assert.deepEqual(bestellungenFuer(mandantVon("kanada")), [{ mandant: mandantVon("kanada"), ...KANADA }]);
});

test("Neues Abo mit Rechnungsadresse in Kanada, der Kunde hat schon eine aktive Nummer: sein Land bleibt Deutschland", async () => {
  await kundeAusDeutschland("mit_nummer", { country: "CA" });
  await legeNummerAn({ id: "num_rechnungsland", tenantId: mandantVon("mit_nummer"), e164: "+4930123456", status: "active", country: "DE" });

  assert.deepEqual(await meldeAboAenderung("mit_nummer"), ANGENOMMEN);
  assert.deepEqual(await landVon(mandantVon("mit_nummer")), DEUTSCHLAND);
});

test("Ein Bestandskunde ändert bei Stripe seine Rechnungsadresse auf die USA: die nächste Meldung zum selben Abo ändert sein Land nicht", async () => {
  await kundeAusDeutschland("umzug", null);
  assert.deepEqual(await meldeAboAenderung("umzug"), ANGENOMMEN);
  assert.deepEqual(await landVon(mandantVon("umzug")), DEUTSCHLAND);

  await nachbau.legeStripeBestandAn(mitAdresse("umzug", { country: "US" }));
  assert.deepEqual(await meldeAboAenderung("umzug"), ANGENOMMEN);
  assert.deepEqual(await landVon(mandantVon("umzug")), DEUTSCHLAND);
});

test("Kauf ohne Konto mit Rechnungsadresse in Kanada: der neue Kunde hat Land CA statt des Standards DE, schon als seine Nummer bestellt wird", async () => {
  const { id: kasse } = await nachbau.beauftrageStripe("/v1/checkout/sessions", {
    mode: "subscription",
    ui_mode: "elements",
    "line_items[0][price]": STARTER.id,
    "metadata[kauf_ohne_konto]": "1",
    "metadata[zustimmung_am]": "2026-12-24T18:00:00.000Z",
  });
  const bezahlt = await nachbau.bezahleKasse({ kasse, email: "kaeufer@rechnungsland.invalid", name: "Max Muster", address: { country: "CA" } });

  assert.deepEqual(await stelleZu(stripeEreignis("checkout.session.completed", bezahlt)), ANGENOMMEN);
  const { rows } = await sql("SELECT id FROM tenant WHERE stripe_customer_id = $1", [bezahlt.customer]);
  assert.equal(rows.length, 1, "der Kauf legt genau einen Kunden an");
  assert.deepEqual(bestellungenFuer(rows[0].id), [{ mandant: rows[0].id, ...KANADA }]);
  assert.deepEqual(await landVon(rows[0].id), KANADA);
});

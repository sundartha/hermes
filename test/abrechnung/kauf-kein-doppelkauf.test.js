import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ABOS_PFAD,
  ALTES_ABO,
  CUSTOMER,
  NEUER_CUSTOMER,
  PREIS,
  geoeffnet,
  kurz,
  meldeBereit,
  mitHermes,
  oeffne,
  stripeFehler,
  stripeStoerung,
  zahlungsstatus,
} from "../helpers/eigene-kasse.js";

const laeuftSchon = (zustand) => ({ status: 409, koerper: { error: "subscription_exists", zustand } });
const NICHT_ERREICHBAR = { status: 502, koerper: { error: "billing_unavailable" } };

for (const zustand of ["aktiv", "zahlung_offen"]) {
  test(`Kunde mit laufendem Abo (${zustand}) will kaufen: Öffnen und Knopf antworten 409 subscription_exists, ohne Aufruf an die Checkout-Sitzungen`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const offen = await geoeffnet(hermes, "starter");
      await hermes.kopieZeigt(zustand);
      stripe.vergissAufrufe();

      assert.deepEqual(kurz(await oeffne(hermes, "business", { kauf: offen.kauf })), laeuftSchon(zustand));
      assert.deepEqual(kurz(await meldeBereit(hermes, offen)), laeuftSchon(zustand));
      assert.deepEqual(stripe.anSitzungen(), [], "Stripe wird nach keiner Checkout-Sitzung gefragt");
    });
  });
}

const KOPIEN = [
  ["ohne_abo", () => {}],
  ["beendet", (stripe) => stripe.fuehreAbo({ id: ALTES_ABO, status: "canceled" })],
];

const NOCH_EINMAL = [
  ["öffnet im selben Browser noch einmal", (hermes, offen) => oeffne(hermes, "starter", { kauf: offen.kauf })],
  ["öffnet aus einem anderen Browser noch einmal", (hermes) => oeffne(hermes, "starter")],
  ["drückt den Knopf noch einmal", (hermes, offen) => meldeBereit(hermes, offen)],
];

for (const [kopie, vorgeschichte] of KOPIEN) {
  for (const [fall, nochEinmal] of NOCH_EINMAL) {
    test(`gerade bezahlt, unsere Kopie sagt noch „${kopie}“, der Kunde ${fall}: 409 subscription_exists statt eines zweiten Kaufs, danach zeigt der Zahlungsstatus das Abo`, async () => {
      await mitHermes(kopie, async (hermes, stripe) => {
        vorgeschichte(stripe);
        const offen = await geoeffnet(hermes, "business");
        stripe.ersteWirdBezahlt();

        assert.deepEqual(kurz(await nochEinmal(hermes, offen)), laeuftSchon("aktiv"));
        assert.equal(stripe.angelegt().length, 1, "neben dem laufenden Abo entsteht keine zweite Sitzung");
        assert.deepEqual(stripe.vorgaenge("festhalten"), [], "an der bezahlten Sitzung ändert sich nichts");
        assert.equal((await zahlungsstatus(hermes)).planSlug, "business", "der Zahlungsstatus zeigt das bezahlte Abo");
      });
    });
  }
}

const LAUFENDE_ABOS = [
  ["ein Abo mit offener Zahlung", (stripe) => stripe.fuehreAbo({ status: "past_due" }), "zahlung_offen"],
  ["ein Abo zu einem Preis, den Hermes nicht kennt", (stripe) => stripe.fuehreAbo({ preis: "price_unbekannt" }), null],
  ["zwei laufende Abos", (stripe) => [stripe.fuehreAbo(), stripe.fuehreAbo()], null],
];

for (const [fall, fuehre, zustand] of LAUFENDE_ABOS) {
  test(`Stripe führt für den Kunden ${fall}, unsere Kopie keines: 409 subscription_exists mit zustand ${zustand}, keine Sitzung`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      fuehre(stripe);
      assert.deepEqual(kurz(await oeffne(hermes)), laeuftSchon(zustand));
      assert.deepEqual(stripe.angelegt(), []);
    });
  });
}

const ZAHLT_WAEHREND = [
  ["seine offenen Sitzungen auflistet", "auflisten", () => undefined],
  ["die alte Sitzung ungültig macht", "ungueltigMachen", () => stripeFehler(400, "checkout_session_not_open")],
];

for (const [fall, vorgang, antwortVonStripe] of ZAHLT_WAEHREND) {
  test(`der Kunde bezahlt genau, während Hermes ${fall}: 409 subscription_exists, keine zweite Sitzung`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      await geoeffnet(hermes, "starter");
      stripe.stoere(vorgang, () => {
        if (stripe.ersteSitzung().status === "open") stripe.ersteWirdBezahlt();
        return antwortVonStripe();
      });
      assert.deepEqual(kurz(await oeffne(hermes, "business")), laeuftSchon("aktiv"));
      assert.equal(stripe.angelegt().length, 1, "neben der bezahlten Sitzung entsteht keine zweite");
    });
  });
}

test("der bezahlte Kauf eines Kunden kommt an, während er die Kasse öffnet und Stripe ihn gerade neu anlegt: 409 subscription_exists statt eines zweiten Abos, danach zeigt der Zahlungsstatus den Kauf", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    await hermes.stripeKundeWird(null);
    stripe.stoere("kundeAnlegen", async () => {
      stripe.fuehreAbo({ kunde: CUSTOMER, preis: PREIS.business });
      await hermes.stripeKundeWird(CUSTOMER);
      return Response.json({ id: NEUER_CUSTOMER, object: "customer" });
    });

    assert.deepEqual(kurz(await oeffne(hermes, "starter")), laeuftSchon("aktiv"));
    assert.equal(stripe.vorgaenge("kundeAnlegen").length, 1, "der Kauf kam an, während Stripe den Kunden anlegte");
    assert.deepEqual(stripe.angelegt(), [], "neben dem gekauften Abo entsteht keine Sitzung");
    assert.equal((await zahlungsstatus(hermes)).planSlug, "business", "der Zahlungsstatus zeigt den gekauften Tarif");
  });
});

test("Abo ist beendet, das Kauf-Cookie zeigt noch auf die alte bezahlte Sitzung: der Kunde bekommt eine neue Sitzung und kann sie bezahlen", async () => {
  await mitHermes("beendet", async (hermes, stripe) => {
    const alt = await geoeffnet(hermes, "starter");
    stripe.ersteWirdBezahlt("canceled");

    const neu = await geoeffnet(hermes, "starter", { kauf: alt.kauf });
    assert.equal(stripe.angelegt().length, 2, "eine neue Sitzung entsteht");
    assert.deepEqual(kurz(await meldeBereit(hermes, neu)), { status: 200, koerper: { bereit: true } });
  });
});

const ABO_LISTE_UNLESBAR = [
  ["Stripe liefert die Abo-Liste nicht", stripeStoerung],
  ["Stripe liefert einen unlesbaren Eintrag in der Abo-Liste", () =>
    Response.json({ object: "list", data: [{ object: "subscription" }], has_more: false, url: ABOS_PFAD })],
];

for (const [fall, antwortVonStripe] of ABO_LISTE_UNLESBAR) {
  test(`${fall}: 502 beim Öffnen und am Knopf einer bezahlten Sitzung, statt auf Verdacht ein zweites Mal zu verkaufen`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const offen = await geoeffnet(hermes, "starter");
      stripe.ersteWirdBezahlt();
      stripe.stoere("abosLesen", antwortVonStripe);

      assert.deepEqual(kurz(await oeffne(hermes)), NICHT_ERREICHBAR);
      assert.equal(stripe.angelegt().length, 1, "keine neue Sitzung");
      assert.deepEqual(kurz(await meldeBereit(hermes, offen)), NICHT_ERREICHBAR);
      assert.deepEqual(stripe.vorgaenge("festhalten"), []);
    });
  });
}

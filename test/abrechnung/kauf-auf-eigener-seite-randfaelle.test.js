import assert from "node:assert/strict";
import { test } from "node:test";

import { KASSE, TENANT, kurz, mitHermes, oeffne, sende } from "../helpers/eigene-kasse.js";

const KASSEN_AUDIT = new Set(["self_service_setup_checkout", "stripe_customer_self_heal"]);

const kassenAudit = (hermes) => hermes.audit.filter(({ event }) => KASSEN_AUDIT.has(event));

test("Hermes ohne öffentliche Adresse: die Kasse antwortet 500 server_unconfigured, legt bei Stripe nichts an und setzt kein Kauf-Cookie", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes, stripe) => {
      const antwort = await oeffne(hermes, "starter");

      assert.deepEqual(kurz(antwort), { status: 500, koerper: { error: "server_unconfigured" } });
      assert.equal(antwort.gesetzt, null, "ohne Rückkehradresse merkt sich der Browser keinen Kauf");
      assert.deepEqual(stripe.anSitzungen(), [], "ohne Rückkehradresse legt Hermes bei Stripe keine Sitzung an");
    },
    { server: { publicUrl: "" } },
  );
});

for (const [fall, body] of [
  ["ohne Tarif", { sprache: "de" }],
  ["mit unbekanntem Tarif gold", { plan: "gold", sprache: "de" }],
]) {
  test(`Kasse ${fall}: 400 mit genau {error:"plan_required"} und kein Aufruf an die Checkout-Sitzungen bei Stripe`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const antwort = await sende(hermes, KASSE, { body });

      assert.deepEqual(kurz(antwort), { status: 400, koerper: { error: "plan_required" } });
      assert.deepEqual(stripe.anSitzungen(), []);
    });
  });
}

test("Kasse öffnet normal: der Betreiber sieht genau einen Audit-Eintrag self_service_setup_checkout mit Mandant, Tarif und mode=elements, keine Selbstheilung", async () => {
  await mitHermes("ohne_abo", async (hermes) => {
    const antwort = await oeffne(hermes, "starter");

    assert.equal(antwort.status, 200, antwort.roh);
    assert.deepEqual(kassenAudit(hermes), [
      { event: "self_service_setup_checkout", detail: `tenant=${TENANT} plan=starter mode=elements` },
    ]);
  });
});

test("Stripe kennt den gespeicherten Kunden nicht mehr: die Kasse heilt sich mit einem neuen Kunden, öffnet und meldet stripe_customer_self_heal im Audit", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    stripe.kenntKundenNichtMehr();

    const antwort = await oeffne(hermes, "starter");

    assert.equal(antwort.status, 200, antwort.roh);
    assert.ok(antwort.koerper.clientSecret, "der Kunde bekommt seine Zahlungsfelder");
    assert.deepEqual(kassenAudit(hermes), [
      { event: "stripe_customer_self_heal", detail: `tenant=${TENANT}` },
      { event: "self_service_setup_checkout", detail: `tenant=${TENANT} plan=starter mode=elements` },
    ]);
  });
});

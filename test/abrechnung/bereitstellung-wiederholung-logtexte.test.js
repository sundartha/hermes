import assert from "node:assert/strict";
import { test } from "node:test";

import { runStripeSubscriptionReconcile } from "../../src/billing/stripe-reconcile.ts";
import { ABGLEICH_KONFIG } from "../helpers/abo-abgleich-mit-liste.js";

const STATE = { tenants: [{ id: "t_1", stripeSubscriptionId: "sub_1" }] };

async function abgleichMitFehler(fehler) {
  const zeilen = [];
  const ergebnis = await runStripeSubscriptionReconcile({
    store: { load: () => STATE },
    abgleichDeps: {
      store: {
        tenantStripe: () => {
          throw fehler;
        },
      },
      config: ABGLEICH_KONFIG,
    },
    logger: { warn: (m) => zeilen.push(m) },
  });
  return { zeilen, ergebnis };
}

test("Stripe-Abgleich: Fehlertext eines Error-Objekts steht im Log", async () => {
  const { zeilen, ergebnis } = await abgleichMitFehler(new Error("kaputt"));
  assert.deepEqual(
    zeilen,
    ["[stripe-reconcile] Abgleich fehlgeschlagen tenant=t_1: kaputt"],
    "ein geworfener Fehler des Abgleichs steht mit Mandant und Meldung im Log",
  );
  assert.equal(ergebnis.errors, 1);
});

test("Stripe-Abgleich: geworfener Text steht im Log", async () => {
  const { zeilen } = await abgleichMitFehler("nur-text");
  assert.deepEqual(
    zeilen,
    ["[stripe-reconcile] Abgleich fehlgeschlagen tenant=t_1: nur-text"],
    "ein geworfener Text des Abgleichs steht mit Mandant und Text im Log",
  );
});

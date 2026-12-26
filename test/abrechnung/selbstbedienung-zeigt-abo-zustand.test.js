import assert from "node:assert/strict";
import { test } from "node:test";

import { KUNDE, mitAngemeldetemKunden } from "../helpers/abo-verwalten-server.js";

const HTTP_OK = 200;
const PERIODENENDE = 1893456000;
const OHNE_STRIPE = {
  fetchAttrappe: async (adresse) => {
    throw new Error(`Die Übersicht fragt Stripe nicht, Aufruf an ${adresse}`);
  },
};

const mitAbo = (zustand) => ({
  subscriptionId: KUNDE.abo,
  planSlug: "starter",
  currentPeriodEnd: PERIODENENDE,
  cancelAtPeriodEnd: false,
  zustand,
  endetAm: null,
});

const KOPIEN = [mitAbo("aktiv"), mitAbo("zahlung_offen"), mitAbo("beendet"), { zustand: "ohne_abo" }];

for (const kopie of KOPIEN) {
  test(`Die Übersicht des Kunden nennt den Zustand seines Abos: ${kopie.zustand}`, async () => {
    await mitAngemeldetemKunden({ stripe: OHNE_STRIPE, kopie }, async ({ hole }) => {
      const { status, body } = await hole("/api/self-service/state");
      assert.equal(status, HTTP_OK);
      assert.equal(body.subscription.zustand, kopie.zustand);
    });
  });
}

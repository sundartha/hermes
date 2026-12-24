import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const {
  speicher: { speicherBereiche },
} = await oeffneFassadeAufPglite();

const ANRUF = "call_kostenbelege_1";

const KOSTENBELEGE = [
  ["callCostEvidence", [ANRUF], [{ traeger: "elevenlabs_convai" }]],
  ["recordCallCostEvidence", [{ callId: ANRUF, traeger: "telnyx_sip" }], { evidence: { id: 1 } }],
];

function attrappe(tabelle) {
  const aufrufe = [];
  const speicher = {};
  for (const [name, , ergebnis] of tabelle) {
    speicher[name] = (...args) => {
      aufrufe.push([name, ...args]);
      return ergebnis;
    };
  }
  return { speicher, aufrufe };
}

test("kostenbelege: jede Bereichsfunktion liefert ein Promise mit Argumenten und Ergebnis der Speicherfunktion", async () => {
  const { speicher, aufrufe } = attrappe(KOSTENBELEGE);
  const funktionen = speicherBereiche(speicher).kostenbelege;
  assert.deepEqual(Object.keys(funktionen), KOSTENBELEGE.map(([name]) => name));
  for (const [name, args, ergebnis] of KOSTENBELEGE) {
    const antwort = funktionen[name](...args);
    assert.ok(antwort instanceof Promise, name);
    assert.deepEqual(await antwort, ergebnis, name);
  }
  assert.deepEqual(aufrufe, KOSTENBELEGE.map(([name, args]) => [name, ...args]));
});

test("kostenbelege: Speicherfunktionen werden erst beim Aufruf gelesen und ein Wurf wird zur Ablehnung", async () => {
  const { speicher } = attrappe(KOSTENBELEGE);
  const funktionen = speicherBereiche(speicher).kostenbelege;
  const [[name, args]] = KOSTENBELEGE;
  speicher[name] = () => "spaet";
  assert.equal(await funktionen[name](...args), "spaet");
  speicher[name] = () => {
    throw new Error("kaputt");
  };
  await assert.rejects(funktionen[name](...args), /kaputt/);
});

async function starteKosten(store) {
  const app = express();
  app.use(
    makeBillingRoutes({
      config: withConfigNamespaces({
        billing: {
          numberMonthlyCostCents: 92,
          platformFixedCostUsdCentsPerMonth: 600,
          providerToBucketRateMicro: 920000,
        },
      }),
      store,
      audit: () => {},
      billing: {},
      tenant: {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("Plattformkosten: ein Wurf beim Lesen der Nummern wird zum Serverfehler statt zum haengenden Aufruf", async () => {
  const app = await starteKosten({
    alleNummern: () => {
      throw new Error("nummern kaputt");
    },
  });
  try {
    const antwort = await abrufMitFrist(`${app.base}/api/billing/platform-costs`);
    assert.equal(antwort.status, 500);
  } finally {
    await app.close();
  }
});

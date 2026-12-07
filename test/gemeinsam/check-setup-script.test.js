import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { saeeBestand } from "./pglite-bestand.js";
import { skriptLaufGegenPglite } from "./skript-lauf-pg.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

async function runCheckSetup(db) {
  const { status, ausgabe } = await skriptLaufGegenPglite(db, ["scripts/check-setup.js"]);
  return { code: status, output: ausgabe };
}

test("npm run check crasht nicht mehr am toten config.ownerNumber (Proxy-Guard-Regression)", async () => {
  const { code, output } = await runCheckSetup(await neueHermesDatenbank());
  assert.doesNotMatch(output, /TypeError: config\.ownerNumber existiert nicht/);
  assert.doesNotMatch(output, /Node\.js v\d/);
  assert.match(output, /Ergebnis:/);
  assert.equal(code, 1);
});

test("npm run check meldet die aktive Owner-Nummer aus dem Store (C-P5: kein Provider-Filter mehr)", async () => {
  const seed = seedState({
    numbers: [
      {
        id: "num_telnyx_only",
        e164: "+4915199999",
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Test" }],
  });
  const db = await neueHermesDatenbank();
  await saeeBestand(db, seed);
  const { output } = await runCheckSetup(db);
  assert.match(output, /Owner-Nummer \(Store\): \+4915199999/);
  assert.doesNotMatch(output, /Keine aktive Owner-Nummer im Store/);
});

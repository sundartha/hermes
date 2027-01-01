import { test } from "node:test";
import assert from "node:assert/strict";
import { SUBSCRIPTION_PATCH_FIELDS } from "../../src/begriffe/eingang.ts";
import { makePgStore, makePgTestStore, legeMandantAn } from "../pg-helpers.js";

const mandantFuer = (feld) => `user_abo_feld_${feld}`;
const ZEITPUNKT = 1_900_000_000;

function wertFuer(feld, standard) {
  if (feld === "planSlug") return "starter";
  if (typeof standard === "boolean") return !standard;
  if (feld.startsWith("currentPeriod") || feld === "endetAm") return ZEITPUNKT;
  if (feld === "zustand") return "zahlung_offen";
  return "sub_5389";
}

test("jedes Abo-Feld hat nach dem Neuladen genau seinen geschriebenen Wert", async () => {
  const felder = Object.keys(SUBSCRIPTION_PATCH_FIELDS);
  assert.ok(felder.length > 0, "die Liste der Abo-Felder ist nicht leer");
  const { store, runner } = await makePgTestStore();
  const geschrieben = new Map();
  for (const feld of felder) {
    const mandant = mandantFuer(feld);
    await legeMandantAn(store, mandant);
    const vorher = (await store.tenantSubscription(mandant))[feld];
    const wert = wertFuer(feld, vorher);
    assert.notEqual(vorher, wert, `Feld ${feld} hat vorher einen anderen Wert`);
    await store.setTenantSubscription(mandant, { [feld]: wert });
    geschrieben.set(feld, wert);
  }

  const neuGeladen = makePgStore(runner);
  await neuGeladen.init();
  for (const [feld, wert] of geschrieben) {
    const abo = await neuGeladen.tenantSubscription(mandantFuer(feld));
    assert.equal(abo[feld], wert, `Feld ${feld} steht nach dem Neuladen in der Datenbank`);
  }
});

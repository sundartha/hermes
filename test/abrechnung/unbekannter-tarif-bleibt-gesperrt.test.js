import assert from "node:assert/strict";
import { test } from "node:test";

import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const UNBEKANNTER_TARIF = "enterprise";
const PERIODENBEGINN = 1893456000;
const PERIODENENDE = 1896134400;

async function speicherMitMandant(tenantId, spalten = {}) {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, tenantId);
  for (const [spalte, wert] of Object.entries(spalten)) {
    await db.query(`UPDATE tenant SET ${spalte} = $1 WHERE id = $2`, [wert, tenantId]);
  }
  await store.init();
  return { store, runner };
}

test("ein unbekannter Tarif im Abo wird abgelehnt (fail-closed)", async () => {
  const { store } = await speicherMitMandant("t_h");
  await assert.rejects(
    store.setTenantSubscription("t_h", { planSlug: UNBEKANNTER_TARIF }),
    /unbekannter Plan-Slug 'enterprise'/,
  );
});

test("ein unbekannter Tarif ändert den Mandanten nicht, auch nicht nach einem späteren Speichern", async () => {
  const { store, runner } = await speicherMitMandant("t_h2");
  await assert.rejects(
    store.setTenantSubscription("t_h2", { planSlug: UNBEKANNTER_TARIF, subscriptionId: "sub_h2" }),
    /unbekannter Plan-Slug 'enterprise'/,
  );
  assert.equal((await store.tenantSubscription("t_h2")).planSlug, null, "Tarif bleibt leer");
  assert.equal((await store.tenantSubscription("t_h2")).subscriptionId, null, "Abo bleibt leer");
  await store.save();
  const neuGeladen = makePgStore(runner);
  await neuGeladen.init();
  assert.equal((await neuGeladen.tenantSubscription("t_h2")).planSlug, null, "auch in der Datenbank kein unbekannter Tarif");
});

test("ein Abo mit fremdem Preis aktiviert nichts und wirft nicht", async () => {
  const { store } = await speicherMitMandant("t_h3");
  const aktivierungen = [];
  const abgleich = abgleichMitAbos({
    tenant: "t_h3",
    store,
    abos: [stripeAbo({ id: "sub_h3", preis: "price_enterprise_fremd" })],
    accounts: { setStatus: async (tenantId, status) => aktivierungen.push([tenantId, status]) },
  });
  await assert.doesNotReject(abgleich, "fremder Preis darf im Abgleich nicht werfen");
  assert.equal((await abgleich).ergebnis, "weiss_nicht", "fremder Preis heisst weiss nicht");
  assert.deepEqual(aktivierungen, [], "nicht aktiviert");
  assert.equal((await store.tenantSubscription("t_h3")).subscriptionId, null, "kein Abo geschrieben");
});

test("ein gespeicherter, nicht mehr angebotener Tarif hält den Abgleich nicht auf", async () => {
  const { store } = await speicherMitMandant("t_j2", {
    stripe_subscription_id: "sub_j2",
    stripe_plan_slug: "legacy-discontinued-plan",
  });
  const aktivierungen = [];
  await assert.doesNotReject(
    abgleichMitAbos({
      tenant: "t_j2",
      store,
      abos: [stripeAbo({ id: "sub_j2", tarif: "starter", beginn: PERIODENBEGINN, ende: PERIODENENDE })],
      accounts: { setStatus: async (tenantId, status) => aktivierungen.push([tenantId, status]) },
    }),
    "alter Tarif darf den Abgleich nicht werfen lassen",
  );
  assert.deepEqual(aktivierungen, [["t_j2", "active"]], "Abgleich lief vollständig durch");
  assert.equal((await store.tenantSubscription("t_j2")).currentPeriodEnd, PERIODENENDE, "Periodenende nachgezogen");
});

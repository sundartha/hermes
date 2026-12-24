import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

async function aktiviere(tenant) {
  const { store } = await makePgTestStore();
  await store.bootstrapTenant("+493055500902", tenant);
  const protokoll = [];
  const ergebnis = await abgleichMitAbos({
    tenant,
    store,
    abos: [stripeAbo({ id: `sub_${tenant}` })],
    audit: (aktion, _anfrage, detail) => protokoll.push([aktion, detail]),
  });
  await store.schreibvorgaengeAbwarten();
  return { protokoll, ergebnis };
}

test("Die Aktivierung eines bezahlten Abos nennt im Prüfprotokoll keinen Budget-Zeitraum", async () => {
  const { protokoll, ergebnis } = await aktiviere("t_aktiv_ohne_zeitraum");

  assert.equal(ergebnis.aktivierung.activated, true);
  const [, zeile] = protokoll.find(([aktion]) => aktion === "stripe_webhook_activate");
  assert.match(zeile, / provision=queued/);
  assert.doesNotMatch(
    zeile,
    /budget_period=/,
    "SOLL: ohne Kostendecke gibt es keinen Budget-Zeitraum, die Protokollzeile nennt ihn nicht",
  );
});

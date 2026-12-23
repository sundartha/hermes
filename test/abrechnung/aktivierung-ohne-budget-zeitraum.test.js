import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const NUTZUNG_SQL = "SELECT budget_period_key AS zeitraum FROM usage WHERE tenant_id = $1";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

async function aktiviere(tenant) {
  const { store, db } = await makePgTestStore();
  await store.bootstrapTenant("+493055500902", tenant);
  const protokoll = [];
  const ergebnis = await abgleichMitAbos({
    tenant,
    store,
    abos: [stripeAbo({ id: `sub_${tenant}` })],
    audit: (aktion, _anfrage, detail) => protokoll.push([aktion, detail]),
  });
  await store.drainFlushes();
  return { store, db, protokoll, ergebnis };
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

test("Die Aktivierung eines bezahlten Abos setzt keinen Budget-Zeitraum in der Nutzung", async () => {
  const tenant = "t_aktiv_ohne_stempel";
  const { store, db } = await aktiviere(tenant);

  const { usage } = store.load();
  assert.equal(
    usage[tenant]?.budgetPeriodKey ?? null,
    null,
    "SOLL: die Aktivierung stempelt keinen Budget-Zeitraum der Kostendecke",
  );
  await db.query(MANDANT_SETZEN_SQL, [tenant]);
  const zeilen = (await db.query(NUTZUNG_SQL, [tenant])).rows;
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.zeitraum !== null),
    [],
    "SOLL: in der Datenbank steht kein Budget-Zeitraum für den Kunden",
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();

const STAENDE = [
  { name: "Ada Lovelace", land: "DE", nummer: "+4915112345678" },
  { name: "Grace Hopper", land: "AT", nummer: "+4366412345678" },
];

async function kundeAusHermes() {
  const kunde = await store.kunde(BOOTSTRAP_TENANT_ID);
  return {
    name: (await store.tenantContext(BOOTSTRAP_TENANT_ID)).ownerName,
    land: kunde.country,
    nummer: kunde.privateNumber,
  };
}

test("Werden Name, Land und eigene Nummer eines Kunden per SQL geändert, liefert Hermes sofort die neuen Werte", async () => {
  for (const stand of STAENDE) {
    await db.query("UPDATE tenant SET owner_name = $2, country = $3, private_number = $4 WHERE id = $1", [BOOTSTRAP_TENANT_ID, stand.name, stand.land, stand.nummer]);
    assert.deepEqual(await kundeAusHermes(), stand);
  }
});

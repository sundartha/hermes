import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();

const STAENDE = [
  { name: "Ada Lovelace", land: "DE", nummer: "+4915112345678" },
  { name: "Grace Hopper", land: "AT", nummer: "+4366412345678" },
];

async function kundeAusHermes() {
  const { mandant, mandantProfil, konto } = store.speicherBereiche(store);
  return {
    name: (await mandant.tenantContext(BOOTSTRAP_TENANT_ID)).ownerName,
    land: (await mandantProfil.tenantGeo(BOOTSTRAP_TENANT_ID)).country,
    nummer: await konto.tenantPrivateNumber(BOOTSTRAP_TENANT_ID),
  };
}

test("Werden Name, Land und eigene Nummer eines Kunden per SQL geändert, liefert Hermes sofort die neuen Werte", async () => {
  for (const stand of STAENDE) {
    await db.query("UPDATE tenant SET owner_name = $2, country = $3, private_number = $4 WHERE id = $1", [BOOTSTRAP_TENANT_ID, stand.name, stand.land, stand.nummer]);
    assert.deepEqual(await kundeAusHermes(), stand);
  }
});

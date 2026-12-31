import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeProvisioner } from "../helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";

test("Nennt Telnyx zu einem Angebot keinen Preis, wird die Nummer aktiv, und ihr Monatspreis bleibt unbekannt statt 0", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();

  await kaufen({ provisioner: fakeProvisioner(), opts: { countryCode: "US" } });

  const gekauft = await nummer();
  assert.equal(gekauft.status, "active");
  assert.equal("monthlyCostCents" in gekauft, false);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

test("Uebernahme: der Speicher des laufenden Dienstes reicht nummerAlsGelesen weiter", async () => {
  const { speicher: store } = await oeffneFassadeAufPglite();
  assert.equal(typeof store.nummerAlsGelesen, "function");
  const zeile = { id: "num_x" };
  assert.equal(store.nummerAlsGelesen(zeile), zeile);
});

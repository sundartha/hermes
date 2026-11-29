import assert from "node:assert/strict";
import { test } from "node:test";

import * as store from "../../src/store.js";

test("Uebernahme: der Speicher des laufenden Dienstes reicht nummerAlsGelesen weiter", async () => {
  await store.oeffneSpeicher();
  assert.equal(typeof store.nummerAlsGelesen, "function");
  assert.equal(store.nummerAlsGelesen({ id: "num_x" }), undefined);
});

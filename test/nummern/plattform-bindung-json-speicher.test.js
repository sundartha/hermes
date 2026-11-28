import assert from "node:assert/strict";
import { test } from "node:test";

import { mitPlattformBindungen } from "../../src/store.js";

test("Speicher ohne Datenbank: mitPlattformBindungen gibt das Ergebnis der Arbeit zurueck", async () => {
  const offene = [{ id: "pnu_json_1", purpose: "alert_sms_sender" }];
  const ergebnis = await mitPlattformBindungen(() => offene);
  assert.deepEqual(ergebnis, offene);
});

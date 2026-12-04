import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

test("Speicher auf Postgres: mitPlattformBindungen gibt das Ergebnis der Arbeit zurueck", async () => {
  const { speicher } = await oeffneFassadeAufPglite();
  const offene = [{ id: "pnu_json_1", purpose: "alert_sms_sender" }];
  const ergebnis = await speicher.mitPlattformBindungen(() => offene);
  assert.deepEqual(ergebnis, offene);
});

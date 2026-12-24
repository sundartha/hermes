import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

test("Speicher auf Postgres: die Fassade gleicht Bindungen ab und liest danach dieselben offenen Bindungen", async () => {
  const { speicher } = await oeffneFassadeAufPglite();
  const offene = await speicher.plattformBindungenAbgleichen([
    { purpose: "alert_sms_sender", e164: "+15005550006", provider: "telnyx", note: "Fassade" },
  ]);
  assert.deepEqual(offene.map(({ purpose, e164 }) => ({ purpose, e164 })), [{ purpose: "alert_sms_sender", e164: "+15005550006" }]);
  assert.deepEqual(await speicher.plattformBindungenLesen(), offene);
});

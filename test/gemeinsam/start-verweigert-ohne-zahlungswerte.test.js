import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const FAELLE = [
  ["ohne STRIPE_SECRET_KEY", { STRIPE_SECRET_KEY: "" }, /fehlt\/ungueltig: STRIPE_SECRET_KEY/],
  ["ohne STRIPE_WEBHOOK_SECRET", { STRIPE_WEBHOOK_SECRET: "" }, /fehlt\/ungueltig: STRIPE_WEBHOOK_SECRET/],
  ["mit NUMBER_SETUP_FEE_CENTS=0", { NUMBER_SETUP_FEE_CENTS: "0" }, /fehlt\/ungueltig: NUMBER_SETUP_FEE_CENTS/],
  [
    "mit Warnschwelle 80 und leerem PLATFORM_ALERT_SMS_TO",
    { PLATFORM_SPEND_WARN_PERCENT: "80", PLATFORM_ALERT_SMS_TO: "" },
    /PLATFORM_ALERT_SMS_TO ist leer/,
  ],
];

for (const [name, umgebung, grund] of FAELLE) {
  test(`Start mit PAYMENT_ENABLED=false, sonst vollstaendig, ${name}: Hermes bricht ab und nennt den Grund`, async () => {
    const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { PAYMENT_ENABLED: "false", ...umgebung } });
    assert.equal(code, 1, output);
    assert.match(output, /Boot wird verweigert/);
    assert.match(output, grund);
  });
}

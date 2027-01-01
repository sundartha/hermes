import assert from "node:assert/strict";
import { test } from "node:test";

import { tenantHasLiveNumber } from "../../src/begriffe/eingang.ts";

const nummer = (status, tenantId = "t_kunde") => ({ id: `num_${status}`, tenantId, e164: "+4930123456", provider: "telnyx", country: "DE", status, providerNumberId: null });

const LAGEN = [
  { fall: "aktiv", numbers: [nummer("active")], haelt: true },
  { fall: "wird gerade gekauft", numbers: [nummer("provisioning")], haelt: true },
  { fall: "freigegeben", numbers: [nummer("released")], haelt: false },
  { fall: "Kauf gescheitert", numbers: [nummer("failed")], haelt: false },
  { fall: "keine", numbers: [], haelt: false },
  { fall: "aktiv, gehört aber einem anderen Kunden", numbers: [nummer("active", "t_anderer")], haelt: false },
  { fall: "eine freigegeben, eine neue aktiv", numbers: [nummer("released"), nummer("active")], haelt: true },
];

for (const { fall, numbers, haelt } of LAGEN) {
  test(`Rufnummer des Kunden, ${fall}: er hält ${haelt ? "eine" : "keine"} Nummer`, () => {
    assert.equal(tenantHasLiveNumber({ numbers }, "t_kunde"), haelt);
  });
}

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { TELNYX_TEST_OWNER_NUMBER, placeCall, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const GERMAN_PREMIUM = "+4990090012345";
const SATELLITE = "+8816123456789";
const ORDINARY_TARGET = "+4915112340080";

const hermes = {};

before(async () => {
  hermes.srv = await starteHermesAufTestdatenbank({
    env: { ...EL_OUTBOUND_BOOT_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]) },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
});

after(async () => {
  await hermes.srv?.stop();
});

async function callsTo(target) {
  const { calls } = await hermes.srv.leseSpeicher();
  return calls.filter((call) => call.to === target);
}

test("SG-08 Anruf an eine Premium-Nummer wird vor dem Wählen abgelehnt", async () => {
  for (const target of [GERMAN_PREMIUM, SATELLITE]) {
    const res = await placeCall(hermes.srv, target);
    assert.equal(res.status, HTTP_FORBIDDEN, target);
    assert.deepEqual(await callsTo(target), [], target);
  }

  const ordinary = await placeCall(hermes.srv, ORDINARY_TARGET);
  assert.equal(ordinary.status, HTTP_OK);
  assert.equal((await callsTo(ORDINARY_TARGET)).length, 1);
});

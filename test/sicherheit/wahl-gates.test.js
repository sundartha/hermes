import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, placeCall, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const CALLS_PER_HOUR = "1";
const GERMAN_PREMIUM = "+4990090012345";
const SATELLITE = "+8816123456789";
const ORDINARY_TARGET = "+4915112340080";
const FIRST_TARGET = "+4915112340081";
const SECOND_TARGET = "+4915112340082";
const CUSTOMER = "t_sg09";
const CUSTOMER_SUBJECT = "sub-sg09";

const hermes = {};

before(async () => {
  hermes.srv = await starteHermesAufTestdatenbank({
    env: { ...EL_OUTBOUND_BOOT_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID, CUSTOMER]), MAX_CALLS_PER_HOUR: CALLS_PER_HOUR },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    seed: seedState({
      tenants: [
        {
          id: CUSTOMER,
          idpSubject: CUSTOMER_SUBJECT,
          status: "active",
          ownerName: "Kundin Neun",
          kycLevel: KYC_LEVEL.CARD,
          ...kontingentSaat(),
        },
      ],
      numbers: [
        {
          id: "num_sg09",
          e164: "+4915110000099",
          tenantId: CUSTOMER,
          provider: "telnyx",
          status: "active",
          providerNumberId: null,
          providerAgentPhoneNumberId: "phnum_h2t1_1",
        },
      ],
      profiles: { [CUSTOMER]: planProfileFor("business") },
    }),
  });
});

after(async () => {
  await hermes.srv?.stop();
});

async function callsTo(target) {
  const { calls } = await hermes.srv.leseSpeicher();
  return calls.filter((call) => call.to === target);
}

function customerCalls(target) {
  return abrufMitFrist(`${hermes.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": CUSTOMER_SUBJECT },
    body: JSON.stringify({ to: target, objective: "Rueckruf vereinbaren", opening_sentence: "Es geht um Folgendes: Rueckruf vereinbaren." }),
  });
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

test("SG-09 Anruf über dem Stundenlimit des Mandanten wird abgelehnt", async () => {
  const first = await customerCalls(FIRST_TARGET);
  assert.equal(first.status, HTTP_OK);
  assert.equal((await callsTo(FIRST_TARGET)).length, 1);

  const second = await customerCalls(SECOND_TARGET);
  assert.equal(second.status, HTTP_TOO_MANY_REQUESTS);
  assert.deepEqual(await callsTo(SECOND_TARGET), []);
});

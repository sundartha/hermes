import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutboundGates } from "../../src/telephony/outbound-gates.ts";
import { config } from "../../src/config.ts";
import { MAX_CALL_DURATION_CAP_S } from "../../src/begriffe/anrufe.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const US_TARGET = "+15551234567";
const DE_OWN_DID = "+4930111222333";
const TENANT = "T";

const REST_FUER_ZEHN_MINUTEN = 300;
const FRIST_BEI_ZEHN_MINUTEN = 660;

function gateWithRemaining(remainingCents) {
  const store = {
    tenantBudgetSnapshot: () => ({ capCents: 100000, spentCents: 0, remainingCents }),
  };
  return makeOutboundGates({ store, config }).gates.find((g) => g.name === "compute_reserve");
}

async function maxDurFor(remainingCents) {
  const ctx = {
    b: {},
    to: US_TARGET,
    fromNumber: DE_OWN_DID,
    tenantId: TENANT,
  };
  await gateWithRemaining(remainingCents).run(ctx);
  return ctx.maxDur;
}

test("KS-P3: compute_reserve leitet die Frist aus dem Restguthaben ab (Bestand: feste 180 s)", async () => {
  assert.equal(await maxDurFor(REST_FUER_ZEHN_MINUTEN), FRIST_BEI_ZEHN_MINUTEN);
  assert.equal(
    await maxDurFor(1_000_000),
    MAX_CALL_DURATION_CAP_S,
    "viel Guthaben -> die absolute Obergrenze, nicht mehr",
  );
});

test("KS-P3: unlesbares Guthaben (D7) gibt die Obergrenze, sperrt aber weiterhin im Geld-Gate", async () => {
  assert.equal(
    await maxDurFor(null),
    MAX_CALL_DURATION_CAP_S,
    "die Frist ist nie unbegrenzt",
  );

  const store = {
    tenantBudgetSnapshot: () => ({ capCents: 100000, spentCents: null, remainingCents: null }),
    withStoreLock: (fn) => fn(),
    tryReserveOutboundBudget: () => false,
    reserveExceedsBudget: () => true,
  };
  const gates = makeOutboundGates({
    store,
    config: withConfigNamespaces({ ...config.safety, ...config.billing }),
  }).gates;
  const ctx = {
    b: {},
    to: US_TARGET,
    fromNumber: DE_OWN_DID,
    tenantId: TENANT,
    requestedBy: "owner",
  };
  await gates.find((g) => g.name === "compute_reserve").run(ctx);
  const denial = await gates.find((g) => g.name === "reserve_budget").run(ctx);
  assert.equal(denial.status, 402, "das Geld-Gate lehnt trotz langer Frist ab");
  assert.ok(!/\d/.test(denial.body.error), "ziffernfreier Sperrtext bei unlesbarem Bucket");
});

test("KS-P3: /voice/incoming persistiert eine guthaben-abgeleitete maxDurationS (Bestand: null)", async () => {
  const srv = await starteHermesAufPglite({
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      numbers: [
        {
          id: "num_owner",
          e164: OWNER_TEST_NUMBER.e164,
          tenantId: BOOTSTRAP_TENANT_ID,
          provider: "telnyx",
          status: "active",
          country: "US",
        },
      ],
    }),
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({
        CallSid: "CAksp3",
        From: "+4915112345678",
        To: OWNER_TEST_NUMBER.e164,
      }),
    });
    assert.equal(res.status, 200);
    const [call] = (await srv.leseSpeicher()).calls;
    assert.ok(call, "Vorbedingung: der Inbound-Call ist angelegt");
    assert.ok(
      Number.isInteger(call.maxDurationS) && call.maxDurationS > 0,
      `maxDurationS ist gesetzt (war im Bestand null), ist: ${call.maxDurationS}`,
    );
    assert.ok(
      call.maxDurationS <= MAX_CALL_DURATION_CAP_S,
      "und niemals ueber der absoluten Obergrenze",
    );
  } finally {
    await srv.stop();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite, starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ELEVENLABS_HOECHSTDAUER_S = 7200;
const SEKUNDEN_JE_MINUTE = 60;
const KUNDE = "t_ksp3_restminuten";
const KUNDENNUMMER = "+4915110003300";
const KONTINGENT_STARTER = 30;
const GEBUCHT = 20;
const ZEHN_RESTMINUTEN = KONTINGENT_STARTER - GEBUCHT;
const PERIODENBEGINN_2026_01_01_SEKUNDEN = Date.UTC(2026, 0, 1) / 1000;

function ruftAn(srv, to, callSid) {
  return abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: callSid, From: "+4915112345678", To: to }),
  });
}

test("KS-P3: /voice/incoming beim Betreiber persistiert maxDurationS = 7200 (ElevenLabs-Hoechstwert, keine Notbremse)", async () => {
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
    const res = await ruftAn(srv, OWNER_TEST_NUMBER.e164, "CAksp3");
    assert.equal(res.status, 200);
    const [call] = (await srv.leseSpeicher()).calls;
    assert.ok(call, "Vorbedingung: der Inbound-Call ist angelegt");
    assert.equal(call.maxDurationS, ELEVENLABS_HOECHSTDAUER_S, `der Betreiber bekommt bei der Annahme 7200 s, ist: ${call.maxDurationS}`);
  } finally {
    await srv.stop();
  }
});

test("KS-P3: /voice/incoming beim Kunden mit 10 Restminuten persistiert maxDurationS = 600 (Restminuten x 60, keine Notbremse)", async () => {
  const seed = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: KUNDE, status: "active", kycLevel: "card", stripePlanSlug: "starter", stripeCurrentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN },
    ],
    numbers: [{ id: "num_ksp3", e164: KUNDENNUMMER, tenantId: KUNDE, provider: "telnyx", status: "active", country: "DE" }],
  });
  seed.usageEvents = [
    {
      id: "ue_ksp3",
      tenantId: KUNDE,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: GEBUCHT,
      costCents: 0,
      occurredAt: "2026-06-01T00:00:00.000Z",
      stripeMeterSent: false,
    },
  ];
  const srv = await starteHermesAufPgliteMitNutzungsereignissen({ env: { MINUTEN_STARTER: String(KONTINGENT_STARTER) }, seed });
  try {
    await srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [KUNDE, "aktiv"]);
    const res = await ruftAn(srv, KUNDENNUMMER, "CAksp3kunde");
    assert.equal(res.status, 200);
    const call = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.tenantId === KUNDE);
    assert.ok(call, `Vorbedingung: der Anruf des Kunden ist angenommen: ${await res.text()}`);
    assert.equal(call.maxDurationS, ZEHN_RESTMINUTEN * SEKUNDEN_JE_MINUTE, `10 Restminuten ergeben bei der Annahme 600 s, ist: ${call.maxDurationS}`);
  } finally {
    await srv.stop();
  }
});

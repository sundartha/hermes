import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { ANRUF_ANLEGEN_SQL } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const FUENF_TAGE_S = 432_000;
const KUNDE = "t_reattach_minuten";
const ANDERE_INSTANZ = "andere-instanz";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({
    env: { MINUTEN_STARTER: "30" },
    seed: {
      ...seedState({
        tenants: [
          { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" },
          {
            id: KUNDE,
            status: "active",
            idpSubject: "sub-reattach-minuten",
            ownerName: "Kunde Wiederanbindung",
            kycLevel: "card",
            stripePlanSlug: "starter",
            stripeCurrentPeriodStart: Math.floor(Date.parse(isoVor(FUENF_TAGE_S)) / MS_JE_SEKUNDE),
          },
        ],
      }),
      usageEvents: [
        {
          id: "ue_reattach_minuten",
          tenantId: KUNDE,
          callId: null,
          kind: USAGE_EVENT_KIND.VOICE_MINUTE,
          quantity: 30,
          costCents: 0,
          occurredAt: isoVor(60),
          stripeMeterSent: false,
        },
      ],
    },
  });
  await srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", [KUNDE]);
  await srv.sql("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() + interval '1 hour')", [ANDERE_INSTANZ]);
}, GRENZE);

after(() => srv?.stop());

async function anrufDerAnderenInstanz(id, tenantId) {
  await srv.sql(ANRUF_ANLEGEN_SQL, [id, tenantId, isoVor(0)]);
  await srv.sql("UPDATE call SET instanz = $2 WHERE id = $1", [id, ANDERE_INSTANZ]);
}

async function meldeLaufend(callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "in-progress" }).toString(),
  });
  await srv.hintergrund.abwarten();
  return antwort.status;
}

async function anrufzeile(callId) {
  const { rows } = await srv.sql("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  return { ...rows[0] };
}

test("Meldet Telnyx einen laufenden Anruf des Betreibers, den eine andere Instanz führt, läuft er ohne Minutengrenze weiter", GRENZE, async () => {
  await anrufDerAnderenInstanz("call_reattach_betreiber", BOOTSTRAP_TENANT_ID);

  assert.equal(await meldeLaufend("call_reattach_betreiber"), HTTP_OK);
  assert.deepEqual(await anrufzeile("call_reattach_betreiber"), { status: "active", failure_reason: null });
});

test("Meldet Telnyx einen laufenden Anruf eines Kunden, den eine andere Instanz führt, und sind seine 30 Minuten verbraucht, beendet Hermes ihn sofort", GRENZE, async () => {
  await anrufDerAnderenInstanz("call_reattach_kunde", KUNDE);

  assert.equal(await meldeLaufend("call_reattach_kunde"), HTTP_OK);
  assert.deepEqual(await anrufzeile("call_reattach_kunde"), { status: "completed", failure_reason: "budget-exhausted" });
});

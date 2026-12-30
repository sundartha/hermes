import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { config } from "../../src/config.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const DATENBANKFRIST_IM_TEST_MS = 120_000;
config.store.webhookZustellungZugriffFristMs = DATENBANKFRIST_IM_TEST_MS;

const { speicher } = await oeffneFassadeAufTestdatenbank();

async function neuerAnruf() {
  const call = speicher.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await speicher.persistCall(call.id);
  return call.id;
}

const profilVon = async (callId) => (await speicher.leseCall(callId)).costProfile;

test("Ein neuer Anruf ist aktiv und hat noch kein Kostenprofil", async () => {
  const call = await speicher.leseCall(await neuerAnruf());
  assert.equal(call.status, "active");
  assert.equal(call.costProfile, null);
});

test("Ein unbekanntes Kostenprofil wird abgelehnt und nicht eingetragen", async () => {
  const callId = await neuerAnruf();
  await assert.rejects(async () => speicher.recordCostProfile(callId, "quatsch"));
  assert.equal(await profilVon(callId), null);
});

test("Ein fehlendes Kostenprofil ändert den Anruf nicht", async () => {
  const callId = await neuerAnruf();
  await speicher.recordCostProfile(callId, null);
  assert.equal(await profilVon(callId), null);
});

test("Das zuerst eingetragene Kostenprofil bleibt, ein zweites ändert es nicht", async () => {
  const callId = await neuerAnruf();
  await speicher.recordCostProfile(callId, KOSTENPROFIL.TELNYX_BUDGET);
  assert.equal(await profilVon(callId), KOSTENPROFIL.TELNYX_BUDGET);
  await speicher.recordCostProfile(callId, KOSTENPROFIL.EL_CONVAI_SIP);
  assert.equal(await profilVon(callId), KOSTENPROFIL.TELNYX_BUDGET);
});

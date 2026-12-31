import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const SUB_OWNER = "sub-owner",
  SUB_B = "sub-b";
const TENANT_B = "B";
const HTTP_OK = 200;
const OWNER_NUM = "+4915200000001",
  B_NUM = "+4915200000002";
const OWNER_NAME = "Jonas Beispiel";
const B_NAME = "Maria";

function seedTwoTenants() {
  const ownerCall = seedCall({
    id: "call_owner",
    twilioSid: "CAowner",
    tenantId: BOOTSTRAP_TENANT_ID,
    status: "completed",
  });
  const bCall = seedCall({ id: "call_b", twilioSid: "CAb", tenantId: TENANT_B, status: "completed" });
  return seedState({
    calls: [ownerCall, bCall],
    actionItems: [
      {
        id: "ai_owner",
        callId: "call_owner",
        text: "Owner-Item",
        type: "todo",
        done: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: "ai_b",
        callId: "call_b",
        text: "B-Item",
        type: "todo",
        done: false,
        createdAt: new Date().toISOString(),
      },
    ],
    notifications: [
      {
        id: "nt_owner",
        title: "Owner-Notif",
        body: "owner",
        callId: "call_owner",
        at: new Date().toISOString(),
      },
      { id: "nt_b", title: "B-Notif", body: "b", callId: "call_b", at: new Date().toISOString() },
    ],
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", idpSubject: SUB_OWNER },
      { id: TENANT_B, status: "active", idpSubject: SUB_B, ownerName: B_NAME },
    ],
    numbers: [
      {
        id: "num_owner",
        e164: OWNER_NUM,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
      {
        id: "num_b",
        e164: B_NUM,
        tenantId: TENANT_B,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
  });
}

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { MULTI_TENANT: "true" }, seed: seedTwoTenants() });
});

after(() => srv?.stop());

const zustandVon = async (idpSub) => {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": idpSub } });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
};
const ids = (liste) => liste.map((eintrag) => eintrag.id);

for (const [wer, idpSub, erwartet] of [
  ["Der Betreiber", SUB_OWNER, { calls: ["call_owner"], actionItems: ["ai_owner"], notifications: ["nt_owner"] }],
  ["Kundin B", SUB_B, { calls: ["call_b"], actionItems: ["ai_b"], notifications: ["nt_b"] }],
]) {
  test(`${wer} sieht unter /api/state nur die eigenen Anrufe, Aufgaben und Meldungen`, async () => {
    const { calls, actionItems, notifications } = await zustandVon(idpSub);
    assert.deepEqual({ calls: ids(calls), actionItems: ids(actionItems), notifications: ids(notifications) }, erwartet);
  });
}

for (const [wer, idpSub, erwartet] of [
  ["Der Betreiber", SUB_OWNER, { number: OWNER_NUM, owner: OWNER_NAME }],
  ["Kundin B", SUB_B, { number: B_NUM, owner: B_NAME }],
]) {
  test(`${wer} sieht unter /api/state nur die eigene Nummer und den eigenen Namen`, async () => {
    const { agent } = await zustandVon(idpSub);
    assert.deepEqual({ number: agent.number, owner: agent.owner }, erwartet);
  });
}

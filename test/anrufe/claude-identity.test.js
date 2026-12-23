import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TENANT_B = "B";
const B_OWNER = "Maria";
const B_NUMBER = "+4915255555555";
const OWNER_NAME = "Jonas Beispiel";

const { speicher, db } = await oeffneFassadeAufPglite();

let store, systemPrompt, disclosureSentence;
before(async () => {
  const seed = seedState({
    calls: [],
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER_NAME },
      { id: TENANT_B, status: "active", ownerName: B_OWNER },
    ],
    numbers: [
      {
        id: "num_b",
        e164: B_NUMBER,
        tenantId: TENANT_B,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
  });
  await saeeBestand(db, seed);
  await speicher.zustandNachladen();
  store = speicher;
  ({ systemPrompt, disclosureSentence } = await import("../../src/claude.js"));
});

const callFor = (tenantId, over = {}) =>
  seedCall({ tenantId, direction: "outbound", callerName: null, ...over });

test("seedState-Erweiterung ist route-faehig: B's Nummer loest auf Tenant B auf", async () => {
  assert.equal((await store.numberRecordByE164(B_NUMBER))?.tenantId ?? null, TENANT_B);
});

test("systemPrompt zieht B's ownerName ueber tenantContext", async () => {
  assert.ok((await systemPrompt(callFor(TENANT_B))).includes(B_OWNER));
});

test("Owner-Call-Persona nennt den Vornamen (G1: systemPrompt = firstName)", async () => {
  assert.ok((await systemPrompt(callFor(BOOTSTRAP_TENANT_ID))).includes(OWNER_NAME.split(" ")[0]));
});

test("disclosureSentence ohne callerName folgt B's ownerName (Fallback bleibt)", async () => {
  assert.ok((await disclosureSentence(callFor(TENANT_B))).includes(B_OWNER));
});

test("disclosureSentence Owner-Call nennt den geseedeten Owner-ownerName (voll)", async () => {
  assert.ok((await disclosureSentence(callFor(BOOTSTRAP_TENANT_ID))).includes(OWNER_NAME));
});

test("callerName wird ignoriert - Tenant-ownerName bindet (G1)", async () => {
  assert.ok((await disclosureSentence(callFor(TENANT_B, { callerName: "Klaus" }))).includes(B_OWNER));
  assert.ok(!(await disclosureSentence(callFor(TENANT_B, { callerName: "Klaus" }))).includes("Klaus"));
});

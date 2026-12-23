import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TENANT_B = "B";
const B_FIRST = "Antonio";
const B_FULL = "Antonio Fotiadis dos Santos Francisco";

let systemPrompt, disclosureSentence;
before(async () => {
  const seed = seedState({
    calls: [],
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel" },
      { id: TENANT_B, status: "active", firstName: B_FIRST, ownerName: B_FULL },
    ],
  });
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(db, seed);
  await speicher.zustandNachladen();
  await import("../../src/config.ts");
  ({ systemPrompt, disclosureSentence } = await import("../../src/claude.js"));
});

const callFor = (tenantId, over = {}) => seedCall({ tenantId, direction: "outbound", ...over });

test("callerName-Override wirkungslos: Disclosure bindet an tenant.ownerName", async () => {
  const sentence = await disclosureSentence(callFor(TENANT_B, { callerName: "Klaus Spoofer" }));
  assert.ok(sentence.includes(B_FULL), "voller Tenant-Name muss in der Offenlegung stehen");
  assert.ok(!sentence.includes("Klaus"), "callerName darf NICHT eingesetzt werden");
});

test("Persona nennt den Vornamen, Offenlegung den vollen Namen (G1)", async () => {
  const call = callFor(TENANT_B, { goal: "Termin" });
  const prompt = await systemPrompt(call);
  assert.ok(prompt.includes(B_FIRST), "systemPrompt-Persona muss den Vornamen tragen");
  assert.ok((await disclosureSentence(call)).includes(B_FULL), "Offenlegung muss den vollen Namen tragen");
});

test("Offenlegung rendert nie '...von .' (kein leerer Name)", async () => {
  const sentence = await disclosureSentence(callFor(TENANT_B));
  assert.ok(!sentence.includes("im Auftrag von ."), "leerer Name darf nie gerendert werden");
  assert.ok(
    !(await disclosureSentence(callFor(BOOTSTRAP_TENANT_ID))).includes("im Auftrag von ."),
    "auch nicht fuer den Owner",
  );
});

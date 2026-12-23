import { test, before } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";

const WERKZEUGSATZ_OFFEN = ["end_call", "get_consult", "look_up", "take_message"];
const WERKZEUGSATZ_BASIS = ["end_call", "take_message"];

let claude;
let store;
let offenerCall;
let geschlossenerCall;

const namen = async (call) => (await claude.agentTools(call)).map((werkzeug) => werkzeug.name).sort();

before(async () => {
  process.env.IN_CALL_CONSULT_ENABLED = "true";
  process.env.CONSULT_ENABLED = "true";
  process.env.ASSISTANT_CONTEXT_ENABLED = "true";
  process.env.LOOKUP_ENABLED = "true";
  process.env.EXA_API_KEY = "test-secp6-exa-key";
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  let db;
  ({ speicher: store, db } = await oeffneFassadeAufPglite());
  await db.query("UPDATE tenant SET owner_name = $2 WHERE id = $1", [BOOTSTRAP_TENANT_ID, OWNER]);
  await store.setProfile(BOOTSTRAP_TENANT_ID, { allowLookup: true, allowConsult: true, maxCallsPerHour: null });
  claude = await import("../../src/claude.js");
  offenerCall = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  offenerCall.answeredAt = new Date().toISOString();
  offenerCall.consultPolledAtMs = Date.now();
  geschlossenerCall = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+15005550006", tenantId: BOOTSTRAP_TENANT_ID });
});

test("SEC-P6-13: bei offenen Kanaelen ist der Werkzeugsatz EXAKT diese vier", async () => {
  assert.deepEqual(await namen(offenerCall), WERKZEUGSATZ_OFFEN);
});

test("SEC-P6-14: ohne Kanaele bleibt exakt der Basissatz", async () => {
  assert.deepEqual(await namen(geschlossenerCall), WERKZEUGSATZ_BASIS);
});

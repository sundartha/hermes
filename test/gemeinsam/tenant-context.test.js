import { test, before } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

let makePgTestStore;
before(async () => {
  ({ makePgTestStore } = await import(".././pg-helpers.js"));
});

test("Fassade pg.js (Testdatenbank) exportiert tenantContext, leerer Owner-Fallback (P2b)", async () => {
  const { store } = await makePgTestStore();
  assert.equal(
    typeof store.tenantContext,
    "function",
    "pg.tenantContext fehlt (Re-Export-Landmine)",
  );
  assert.equal((await store.tenantContext(BOOTSTRAP_TENANT_ID)).ownerName, "");
});

test("Fassade pg.js (Testdatenbank) exportiert seedBootstrapNumber -> Bestandsnummer routbar", async () => {
  const { store } = await makePgTestStore();
  const E164 = "+13125550199";
  assert.equal((await store.numberRecordByE164(E164))?.tenantId ?? null, null, "vor dem Seed routet die Nummer nicht");
  await store.seedBootstrapNumber(E164, BOOTSTRAP_TENANT_ID, "telnyx");
  assert.equal(
    (await store.numberRecordByE164(E164))?.tenantId ?? null,
    BOOTSTRAP_TENANT_ID,
    "geseedete Owner-Nummer routet",
  );
});

test("Fassade pg.js (Testdatenbank) exportiert usageOf und liefert nie undefined", async () => {
  const { store } = await makePgTestStore();
  assert.equal(typeof store.usageOf, "function", "pg.usageOf fehlt (Re-Export-Landmine)");
  assert.ok(await store.usageOf(BOOTSTRAP_TENANT_ID), "Owner-Bucket vorhanden");
  assert.ok(
    await store.usageOf("unbekannt-tenant"),
    "Tenant ohne Bucket -> Lazy-Default, nicht undefined",
  );
});

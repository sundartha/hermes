import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from ".././helpers.js";
import { tenantContext, makeDefaultState } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OTHER_OWNER = "Mara";
const PASSED_OWNER = "Test Owner";

let makePgTestStore;
before(async () => {
  ({ makePgTestStore } = await import(".././pg-helpers.js"));
});

test("tenantContext nutzt den durchgereichten ownerName als Owner-Fallback", () => {
  const s = makeDefaultState();
  const ctx = tenantContext(s, PASSED_OWNER, BOOTSTRAP_TENANT_ID);
  assert.equal(ctx.tenantId, BOOTSTRAP_TENANT_ID);
  assert.equal(ctx.ownerName, PASSED_OWNER);
  assert.equal(ctx.firstName, PASSED_OWNER.split(" ")[0]);
  assert.equal(ctx.settings, s.settings[BOOTSTRAP_TENANT_ID], "settings ist die Owner-Bucket-Referenz");
  assert.equal(Object.hasOwn(ctx, "calendar"), false, "der Kalender kommt nur aus der Datenbank");
});

test("Fallback greift auch ohne s.tenants (seedState-Shape)", () => {
  const s = seedState({ calls: [seedCall({ id: "call1" })] });
  const ctx = tenantContext(s, PASSED_OWNER, BOOTSTRAP_TENANT_ID);
  assert.equal(ctx.ownerName, PASSED_OWNER);
});

test("ein eigener tenant.ownerName gewinnt vor dem durchgereichten Fallback", () => {
  const s = makeDefaultState();
  s.tenants = [{ id: BOOTSTRAP_TENANT_ID, ownerName: OTHER_OWNER }];
  const ctx = tenantContext(s, PASSED_OWNER, BOOTSTRAP_TENANT_ID);
  assert.equal(ctx.ownerName, OTHER_OWNER);
});

test("Fassade pg.js (pglite) exportiert tenantContext, leerer Owner-Fallback (P2b)", async () => {
  const { store } = await makePgTestStore();
  assert.equal(
    typeof store.tenantContext,
    "function",
    "pg.tenantContext fehlt (Re-Export-Landmine)",
  );
  assert.equal((await store.tenantContext(BOOTSTRAP_TENANT_ID)).ownerName, "");
});

test("Fassade pg.js (pglite) exportiert seedBootstrapNumber -> Bestandsnummer routbar", async () => {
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

test("Fassade pg.js (pglite) exportiert usageOf und liefert nie undefined", async () => {
  const { store } = await makePgTestStore();
  assert.equal(typeof store.usageOf, "function", "pg.usageOf fehlt (Re-Export-Landmine)");
  assert.ok(await store.usageOf(BOOTSTRAP_TENANT_ID), "Owner-Bucket vorhanden");
  assert.ok(
    await store.usageOf("unbekannt-tenant"),
    "Tenant ohne Bucket -> Lazy-Default, nicht undefined",
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

test("pg: Freitext wird abgelehnt (Katalog-Check), agentStyle bleibt null", async () => {
  const { store } = await makePgTestStore();
  await store.updateSettings(BOOTSTRAP_TENANT_ID, { agentStyle: "DR. X VON BANK Y" });
  assert.equal((await store.kunde(BOOTSTRAP_TENANT_ID)).settings.agentStyle, null);
});

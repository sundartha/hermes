import { test } from "node:test";
import assert from "node:assert/strict";

import { PRICES, tokensOf } from "../_prices.js";
import { makePgTestStore } from "../pg-helpers.js";

const KUNDE = "tenant_a";
const NICHTS_GEBUCHT = { costCents: 0, inputTokens: 0, outputTokens: 0 };

async function speicherMitKunde() {
  const { store, db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [KUNDE]);
  return store;
}

async function gebucht(store) {
  const { costCents, inputTokens, outputTokens } = await store.usageOf(KUNDE);
  return { costCents, inputTokens, outputTokens };
}

test("Eine Gebühr von -1 Cent wird nicht gebucht, die Kosten des Kunden bleiben bei 0", async () => {
  const store = await speicherMitKunde();
  await store.addResearchFeeCostCents(KUNDE, -1);
  assert.deepEqual(await gebucht(store), NICHTS_GEBUCHT);
});

test("Ein KI-Verbrauch mit unlesbarer Tokenzahl wird nicht gebucht, Kosten und Tokens des Kunden bleiben bei 0", async () => {
  const store = await speicherMitKunde();
  await store.trackUsage(KUNDE, { ...tokensOf(10_000_000), outputTokens: NaN }, PRICES);
  assert.deepEqual(await gebucht(store), NICHTS_GEBUCHT);
});

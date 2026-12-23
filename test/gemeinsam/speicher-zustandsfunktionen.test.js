import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";

test("anrufpauseGelesen liest im Postgres-Teststore den zuletzt gesetzten Wert", async () => {
  const { store } = await makePgTestStore();
  assert.equal(await store.anrufpauseGelesen(), false);
  await store.setzeAnrufpause(true);
  assert.equal(await store.anrufpauseGelesen(), true);
});

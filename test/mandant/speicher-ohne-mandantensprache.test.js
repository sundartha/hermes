import assert from "node:assert/strict";
import { test } from "node:test";
import * as eingang from "../../src/store.js";
import { makePgTestStore } from "../pg-helpers.js";

const sprachmethoden = (speicher) => Object.keys(speicher).filter((name) => /language/i.test(name));

test("Der Postgres-Speicher bietet keine Methode zur Sprache eines Mandanten", async () => {
  const { store } = await makePgTestStore();
  assert.deepEqual(sprachmethoden(store), []);
});

test("Der Speicher-Eingang bietet keine Methode zur Sprache eines Mandanten", () => {
  assert.deepEqual(sprachmethoden(eingang), []);
});

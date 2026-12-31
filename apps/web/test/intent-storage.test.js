import assert from "node:assert/strict";
import { test } from "node:test";
import { readFreshIntent, saveIntent } from "../src/lib/intent-storage.js";

const KEY = "vorhaben";
const FIFTEEN_MINUTES_MS = 900_000;

function storageOf(entries = {}) {
  const saved = new Map(Object.entries(entries));
  return { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
}

test("Was der Kunde vor der Anmeldung vorhatte, gilt nach genau 15 Minuten noch", () => {
  const storage = storageOf();
  saveIntent(storage, KEY, { now: 0, setupIntentId: "seti_1" });
  assert.deepEqual(readFreshIntent(storage, KEY, FIFTEEN_MINUTES_MS), { at: 0, setupIntentId: "seti_1" });
});

test("Eine Millisekunde nach Ablauf der 15 Minuten gilt es nicht mehr", () => {
  const storage = storageOf();
  saveIntent(storage, KEY, { now: 0, setupIntentId: "seti_1" });
  assert.equal(readFreshIntent(storage, KEY, FIFTEEN_MINUTES_MS + 1), null);
});

test("Sperrt der Browser den Speicher, ist nichts gemerkt, und nichts bricht ab", () => {
  saveIntent(null, KEY, { now: 0, setupIntentId: "seti_1" });
  assert.equal(readFreshIntent(null, KEY, 0), null);
});

test("Ist der gespeicherte Inhalt unlesbar, ist nichts gemerkt, und nichts bricht ab", () => {
  assert.equal(readFreshIntent(storageOf({ [KEY]: "{kaputt" }), KEY, 0), null);
});

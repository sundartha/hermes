import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, test } from "node:test";

import { seedCall } from "../helpers.js";

const ANRUF = "call_ende_einmal_json";
let jsonStore;

before(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-ende-einmal-"));
  await import("../../src/config.ts");
  jsonStore = await import("../../src/store.js");
});

test("Beenden einmal im JSON-Speicher: der erste Aufruf beendet, der zweite und ein unbekannter Anruf melden verloren", async () => {
  jsonStore.load().calls.push(seedCall({ id: ANRUF, status: "active" }));
  assert.equal(await jsonStore.beendeAnrufEinmal(ANRUF, "failed"), true);
  assert.equal(jsonStore.getCall(ANRUF).status, "failed");
  assert.equal(await jsonStore.beendeAnrufEinmal(ANRUF, "completed"), false);
  assert.equal(jsonStore.getCall(ANRUF).status, "failed");
  assert.equal(await jsonStore.beendeAnrufEinmal("call_gibt_es_nicht"), false);
});

test("Beenden einmal im JSON-Speicher: der Gewinner schreibt den Grund, der Verlierer aendert ihn nicht", async () => {
  const id = "call_ende_einmal_json_grund";
  jsonStore.load().calls.push(seedCall({ id, status: "active" }));
  assert.equal(await jsonStore.beendeAnrufEinmal(id, "failed", "el_nicht_angenommen"), true);
  assert.equal(await jsonStore.beendeAnrufEinmal(id, "failed", "zustand_fehlt"), false);
  assert.equal(jsonStore.getCall(id).failureReason, "el_nicht_angenommen");
});

test("Beenden einmal im JSON-Speicher: ohne Grund bleibt failureReason leer", async () => {
  const id = "call_ende_einmal_json_ohne";
  jsonStore.load().calls.push(seedCall({ id, status: "active" }));
  assert.equal(await jsonStore.beendeAnrufEinmal(id, "completed", null), true);
  assert.ok(!jsonStore.getCall(id).failureReason);
});

test("Beenden einmal im JSON-Speicher: ein schon vermerkter Grund bleibt der erste", async () => {
  const id = "call_ende_einmal_json_erster";
  jsonStore.load().calls.push(seedCall({ id, status: "active", failureReason: "erster_grund" }));
  assert.equal(await jsonStore.beendeAnrufEinmal(id, "failed", "zweiter_grund"), true);
  assert.equal(jsonStore.getCall(id).failureReason, "erster_grund");
});

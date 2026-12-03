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
  jsonStore = await import("../../src/store/json.js");
});

test("Beenden einmal im JSON-Speicher: der erste Aufruf beendet, der zweite und ein unbekannter Anruf melden verloren", async () => {
  jsonStore.load().calls.push(seedCall({ id: ANRUF, status: "active" }));
  assert.equal(await jsonStore.beendeAnrufEinmal(ANRUF, "failed"), true);
  assert.equal(jsonStore.getCall(ANRUF).status, "failed");
  assert.equal(await jsonStore.beendeAnrufEinmal(ANRUF, "completed"), false);
  assert.equal(jsonStore.getCall(ANRUF).status, "failed");
  assert.equal(await jsonStore.beendeAnrufEinmal("call_gibt_es_nicht"), false);
});

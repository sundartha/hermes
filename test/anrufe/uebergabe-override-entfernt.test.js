import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("Die zweite Übergabe-Entscheidung neben anrufStart gibt es nicht mehr", () => {
  const pfad = fileURLToPath(new URL("../../src/elevenlabs/uebergabe-override.ts", import.meta.url));
  assert.equal(existsSync(pfad), false);
});

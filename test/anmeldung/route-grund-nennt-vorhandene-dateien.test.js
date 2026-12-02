import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { PUBLIC_ROUTES } from "../../src/route-policy.js";

test("Grund der Lookup-Route nennt nur Quelldateien, die es gibt", () => {
  const route = PUBLIC_ROUTES.find(
    (r) => r.method === "POST" && r.path === "/webhooks/elevenlabs/lookup",
  );
  const pfade = route.reason.match(/research\/[a-z-]+\.[jt]s/g);
  assert.deepEqual(pfade, ["research/registry.ts"]);
  for (const pfad of pfade) {
    assert.ok(existsSync(new URL(`../../src/${pfad}`, import.meta.url)), pfad);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

test("T-wing-canvas-inject-no-leak: kein __WING_ENGINE__-Rest im Serve-Output aller Widgets", async () => {
  const ausgeliefert = await ausgelieferteWidgets();
  for (const id of ["call", "agent-status", "my-number", "calls"]) {
    assert.ok(!ausgeliefert[id].includes("__WING_ENGINE__"), `${id}: kein Platzhalter-Leak`);
  }
});

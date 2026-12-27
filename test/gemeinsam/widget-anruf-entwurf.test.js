import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const SKRIPT = kartenSkript((await ausgelieferteWidgets()).call);

test("widget-anruf Zustände: die Karte trägt je Status die Klasse ph-dial, ph-live, ph-done, ph-fail oder ph-cancel", () => {
  const { melde, hole } = anrufkarteMitFluegel(SKRIPT);
  const klasse = () => hole(".w").className;
  assert.equal(klasse(), "w ph-dial");
  const erwartet = { in_progress: "w ph-live", completed: "w ph-done", failed: "w ph-fail", cancelled: "w ph-cancel", dialing: "w ph-dial" };
  for (const [status, name] of Object.entries(erwartet)) {
    melde(status);
    assert.equal(klasse(), name, status);
  }
  melde("in_progress");
  melde("unbekannt");
  assert.equal(klasse(), "w ph-live");
});

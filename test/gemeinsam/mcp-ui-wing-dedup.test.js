import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { WING_PNG } from "../../design-system/components/brand/wing-image.js";

const AUSGELIEFERT = await ausgelieferteWidgets();
const EINMAL = 1;
const WING_DRIFT_KEYFRAMES = /@keyframes\s+hermesWingDrift/g;
const WING_PLATZHALTER = /__WING_[A-Z_]+__/;

function vorkommen(text, gesucht) {
  return text.split(gesucht).length - 1;
}

function pruefeWingGenauEinmal(id) {
  const html = AUSGELIEFERT[id];
  assert.equal(vorkommen(html, WING_PNG), EINMAL, "WING_PNG genau einmal (nur injiziert, keine Kopie in der Quelle)");
  assert.equal((html.match(WING_DRIFT_KEYFRAMES) ?? []).length, EINMAL, "Wing-Keyframes genau einmal");
  assert.doesNotMatch(html, WING_PLATZHALTER, "kein Wing-Platzhalter bleibt im ausgelieferten Widget stehen");
}

test("T-wing-dedup-once-agent-status: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal", () => {
  pruefeWingGenauEinmal("agent-status");
});

test("T-wing-dedup-once-my-number: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal", () => {
  pruefeWingGenauEinmal("my-number");
});

test("T-wing-dedup-once-calls: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal", () => {
  pruefeWingGenauEinmal("calls");
});

test("T-wing-dedup-once-call: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal", () => {
  pruefeWingGenauEinmal("call");
});

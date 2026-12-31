import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { WING_PNG } from "../../design-system/components/brand/wing-image.js";

const AUSGELIEFERT = await ausgelieferteWidgets();
const EINMAL = 1;
const WING_DRIFT_KEYFRAMES = /@keyframes\s+hermesWingDrift/g;
const PLATZHALTER = /__[A-Z0-9]+(?:_[A-Z0-9]+)*__/;

function vorkommen(text, gesucht) {
  return text.split(gesucht).length - 1;
}

function pruefeWingGenauEinmal(id) {
  const html = AUSGELIEFERT[id];
  assert.equal(vorkommen(html, WING_PNG), EINMAL, "WING_PNG genau einmal (nur injiziert, keine Kopie in der Quelle)");
  assert.equal((html.match(WING_DRIFT_KEYFRAMES) ?? []).length, EINMAL, "Wing-Keyframes genau einmal");
  assert.equal(PLATZHALTER.exec(html)?.[0], undefined, "kein Platzhalter bleibt im ausgelieferten Widget stehen");
}

test("T-wing-dedup-once-agent-status: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal und keinen unersetzten Platzhalter", () => {
  pruefeWingGenauEinmal("agent-status");
});

test("T-wing-dedup-once-my-number: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal und keinen unersetzten Platzhalter", () => {
  pruefeWingGenauEinmal("my-number");
});

test("T-wing-dedup-once-calls: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal und keinen unersetzten Platzhalter", () => {
  pruefeWingGenauEinmal("calls");
});

test("T-wing-dedup-once-call: ausgeliefertes Widget traegt WING_PNG und die Wing-Keyframes genau einmal und keinen unersetzten Platzhalter", () => {
  pruefeWingGenauEinmal("call");
});

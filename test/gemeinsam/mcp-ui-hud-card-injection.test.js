import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const AUSGELIEFERT = await ausgelieferteWidgets();
const READ_ONLY_WIDGET_IDS = ["agent-status", "my-number", "calls"];

test("T-hud-card-no-leak: kein __HUD_CARD_CSS__/__WING_CANVAS_MOUNT__-Rest in den drei ausgelieferten Read-only-Widgets", () => {
  for (const id of READ_ONLY_WIDGET_IDS) {
    const html = AUSGELIEFERT[id];
    assert.ok(!html.includes("__HUD_CARD_CSS__"), `${id}: kein HUD_CARD_CSS-Platzhalter-Leak`);
    assert.ok(!html.includes("__WING_CANVAS_MOUNT__"), `${id}: kein WING_CANVAS_MOUNT-Platzhalter-Leak`);
  }
});

test("T-hud-card-defensive-ac6: kein <button/href=/callTool/innerHTML in den drei ausgelieferten Read-only-Widgets", () => {
  for (const id of READ_ONLY_WIDGET_IDS) {
    const html = AUSGELIEFERT[id];
    assert.doesNotMatch(html, /<button/, `${id}: kein <button> (read-only)`);
    assert.doesNotMatch(html, /href\s*=/, `${id}: kein href-Linkback`);
    assert.ok(!html.includes("callTool"), `${id}: kein callTool (read-only, kein Callback)`);
    assert.ok(!html.includes("innerHTML"), `${id}: kein innerHTML (XSS-Gate, S1)`);
  }
});

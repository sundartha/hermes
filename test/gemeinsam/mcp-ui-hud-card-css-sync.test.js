import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";

const { call: CALL_HTML, "agent-status": AGENT_STATUS_HTML } = await ausgelieferteWidgets();

const SHARED_CUSTOM_PROPERTIES = [
  "color-night", "color-card", "color-card-2", "color-white",
  "radius-card", "radius-pill", "font-sans", "ease",
  "color-accent-light", "color-accent-light-strong",
  "color-accent-light-rgb", "color-accent-light-glow",
];

const SHARED_RULE_SELECTORS = ["body", "\\.wing-canvas-mount", "\\.wing-canvas-mount canvas"];

function customPropertyValue(css, name, source) {
  const match = css.match(new RegExp(`--${name}:([^;]+);`));
  assert.ok(match, `--${name} nicht gefunden in ${source}`);
  return match[1];
}

function ruleBody(css, selectorSource, source) {
  const match = css.match(new RegExp(`${selectorSource}\\{([^}]*)\\}`));
  assert.ok(match, `Regel "${selectorSource}" nicht gefunden in ${source}`);
  return match[1].replace(/\s+/g, "");
}

test("T-hud-card-css-sync-tokens: geteilte Custom Properties sind wortgleich in call und agent-status", () => {
  for (const name of SHARED_CUSTOM_PROPERTIES) {
    const fromCallHtml = customPropertyValue(CALL_HTML, name, "call.html");
    const fromAgentStatus = customPropertyValue(AGENT_STATUS_HTML, name, "agent-status.html");
    assert.equal(
      fromAgentStatus, fromCallHtml,
      `--${name} ist auseinandergelaufen (call.html="${fromCallHtml}" vs agent-status.html="${fromAgentStatus}") - beide Orte synchron pflegen`,
    );
  }
});

test("T-hud-card-css-sync-rules: geteilte Basisregeln (body/.wing-canvas-mount) sind in call und agent-status wortgleich (whitespace-normalisiert)", () => {
  for (const selector of SHARED_RULE_SELECTORS) {
    const fromCallHtml = ruleBody(CALL_HTML, selector, "call.html");
    const fromAgentStatus = ruleBody(AGENT_STATUS_HTML, selector, "agent-status.html");
    assert.equal(
      fromAgentStatus, fromCallHtml,
      `Regel "${selector}" ist auseinandergelaufen - beide Orte synchron pflegen`,
    );
  }
});

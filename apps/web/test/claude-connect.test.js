import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_ADMIN_CONNECT_URL, CLAUDE_CONNECT_URL, MCP_URL } from "../src/lib/agent-docs.js";
import { HOME_GERMAN } from "../src/lib/home-german.js";

const USER_URL =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const ADMIN_URL =
  "https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";

const COPY = {
  en: {
    btn: "Add to Claude",
    newTab: " (opens in new tab)",
  },
  de: {
    btn: "Mit Claude verbinden",
    newTab: " (öffnet in neuem Tab)",
  },
};

test("Konstanten: Nutzer- und Admin-Link, MCP_URL als einzige Quelle", () => {
  assert.equal(CLAUDE_CONNECT_URL, USER_URL);
  assert.equal(CLAUDE_ADMIN_CONNECT_URL, ADMIN_URL);
  for (const [url, page] of [
    [CLAUDE_CONNECT_URL, "customize"],
    [CLAUDE_ADMIN_CONNECT_URL, "admin-settings"],
  ]) {
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, `https://claude.ai/${page}/connectors`);
    assert.equal(parsed.searchParams.get("modal"), "add-custom-connector");
    assert.equal(parsed.searchParams.get("connectorName"), "Hermes");
    assert.equal(parsed.searchParams.get("connectorUrl"), MCP_URL);
  }
});

test("DE-Woerterbuch (home.js) kennt die Claude-Keys wortgleich", () => {
  const expected = {
    addClaude: COPY.de.btn,
    newTab: COPY.de.newTab,
  };
  for (const [key, text] of Object.entries(expected)) {
    assert.equal(HOME_GERMAN[key], text, `DE-Woerterbuch: ${key} fehlt oder weicht ab`);
  }
});

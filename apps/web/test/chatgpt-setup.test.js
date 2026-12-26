import { test } from "node:test";
import assert from "node:assert/strict";
import { CHATGPT_PLUGINS_URL } from "../src/lib/agent-docs.js";

const OFFIZIELL = "https://chatgpt.com/plugins";
const IM_BROWSER = "#no_universal_links";

test("ChatGPT-Setup: der Plugins-Link ist die offizielle Adresse, bleibt im Browser und hat keine Parameter", () => {
  assert.equal(CHATGPT_PLUGINS_URL, OFFIZIELL + IM_BROWSER);
  assert.ok(!CHATGPT_PLUGINS_URL.includes("?"));
});

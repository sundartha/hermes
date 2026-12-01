import assert from "node:assert/strict";
import http from "node:http";
import { test, before, after } from "node:test";

import { tempDataDir, seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TRUNCATED = '{"summary": "Der Anrufer wollte';
const TRANSCRIPT = [
  { role: "agent", text: "Koennen wir einen Termin vereinbaren?" },
  { role: "caller", text: "Ja, Dienstag passt." },
];

let server;
let modelText = TRUNCATED;
let summarizeCall;
let store;

before(async () => {
  server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "msg_unlesbar",
          type: "message",
          role: "assistant",
          model: "claude-haiku-4-5",
          content: [{ type: "text", text: modelText }],
          stop_reason: "max_tokens",
          stop_sequence: null,
          usage: { input_tokens: 20, output_tokens: 30 },
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.ANTHROPIC_API_KEY = "test-unlesbar-key";
  process.env.DATA_DIR = tempDataDir(
    seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }],
      calls: [
        seedCall({ id: "call_unlesbar", direction: "inbound", transcript: TRANSCRIPT }),
        seedCall({ id: "call_anbieter", direction: "inbound", transcript: TRANSCRIPT, summary: "Anbieter-Text" }),
      ],
    }),
  );
  store = await import("../../src/store.js");
  ({ summarizeCall } = await import("../../src/claude.js"));
});

after(async () => {
  await new Promise((r) => server.close(r));
});

test("abgeschnittenes JSON: call.summary bleibt null und enthaelt nicht den Antworttext", async () => {
  modelText = TRUNCATED;
  const call = store.getCall("call_unlesbar");
  await summarizeCall(call);
  assert.equal(store.getCall("call_unlesbar").summary, null);
});

test("abgeschnittenes JSON: ein Anbieter-Text bleibt erhalten", async () => {
  modelText = TRUNCATED;
  const call = store.getCall("call_anbieter");
  await summarizeCall(call);
  assert.equal(store.getCall("call_anbieter").summary, "Anbieter-Text");
});

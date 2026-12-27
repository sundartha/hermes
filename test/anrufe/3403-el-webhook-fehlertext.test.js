import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const { makeElevenLabsWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs.ts");
const { config } = await import("../../src/config.ts");

const TOOL_TOKEN = "fehlertext-tool-token-testgeheim";
const HTTP_OK = 200;
const LOOKUP_PFAD = "/webhooks/elevenlabs/lookup";

config.voice.elevenLabsToolToken = TOOL_TOKEN;

test("Recherche-Webhook: scheitert er, nachdem die Antwort schon begonnen hat, endet sie ohne zweite Antwort", async () => {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.writeHead(HTTP_OK, { "Content-Type": "text/plain" });
    res.write("begonnen");
    next();
  });
  const store = {
    aktiveAnrufeMitSchluessel: async () => {
      throw new Error("spaet");
    },
  };
  app.use(
    makeElevenLabsWebhookRoutes({
      store,
      config,
      consultSlots: {},
      onConsultRaised: () => {},
      auditFor: () => {},
    }),
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const original = console.error;
  console.error = () => {};
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${LOOKUP_PFAD}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
      body: JSON.stringify({ conversation_id: "conv_fehlertext", query: "Suche" }),
    });
    assert.equal(res.status, HTTP_OK);
    assert.equal(await res.text(), "begonnen");
  } finally {
    console.error = original;
    await new Promise((resolve) => server.close(resolve));
  }
});

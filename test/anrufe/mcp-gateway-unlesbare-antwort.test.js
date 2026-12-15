import assert from "node:assert/strict";
import http from "node:http";
import { test, before, after } from "node:test";

import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";

const TEXT_ANTWORT_UNVOLLSTAENDIG = "The phone agent returned an incomplete response. Please try again later.";
const PLACE_ARGS = { to: "+4915112345678", objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" };

let gateway;

before(async () => {
  gateway = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("kein json");
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
});

after(async () => {
  delete process.env.GATEWAY_URL;
  await new Promise((resolve) => gateway.close(resolve));
});

test("mcp-gateway-unlesbare-antwort: place_call bei Status 200 und nicht lesbarem Koerper meldet UPSTREAM_INCOMPLETE", async () => {
  const handler = captureToolHandlers({ identity: null, scopedTenant: "tenant_unlesbar", language: "en", consultAllowed: true }).get("place_call");
  const result = await handler(PLACE_ARGS);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, TEXT_ANTWORT_UNVOLLSTAENDIG);
});

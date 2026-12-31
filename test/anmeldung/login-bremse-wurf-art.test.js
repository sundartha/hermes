import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { createGeteilterRateLimiter } from "../../src/utils/middleware.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_TOO_MANY = 429;
const HTTP_UNAVAILABLE = 503;
const GRENZE = 10;

async function loginMitZaehlung(zaehlen) {
  const app = express();
  app.get("/login", createGeteilterRateLimiter({ zaehlen, zweck: "login", limit: GRENZE }), (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const laufend = app.listen(0, "127.0.0.1", () => resolve(laufend));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/login`);
    return { antwort, koerper: await antwort.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Login-Bremse: Scheitert die Zählung, bekommt der Besucher 503 mit Retry-After 5 und festem Text ohne Fehlerdetail", async (t) => {
  t.mock.method(console, "error", () => {});
  const { antwort, koerper } = await loginMitZaehlung(() => Promise.reject(new Error("kaputt")));
  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  assert.equal(antwort.headers.get("retry-after"), "5");
  assert.deepEqual(koerper, { error: "service unavailable" });
});

for (const [fall, vergangenMs, sekunden] of [
  ["sofort nach Beginn der Minute", 0, "60"],
  ["nach 29,5 Sekunden, die angefangene Sekunde zählt", 29_500, "31"],
  ["nach 30 Sekunden", 30_000, "30"],
  ["kurz vor Ende der Minute", 59_999, "1"],
  ["genau am Ende der Minute", 60_000, "1"],
]) {
  test(`Login-Bremse: Wer zu oft kommt, wartet ${fall} noch ${sekunden} Sekunden`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const { antwort } = await loginMitZaehlung(async () => ({ anzahl: GRENZE + 1, beginnMs: Date.now() - vergangenMs }));
    assert.equal(antwort.status, HTTP_TOO_MANY);
    assert.equal(antwort.headers.get("retry-after"), sekunden);
  });
}

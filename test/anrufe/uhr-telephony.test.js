import assert from "node:assert/strict";
import { mock, test } from "node:test";

import express from "express";

import { installGlobalMiddleware } from "../../src/app.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitRoutenServer } from "./routen-server.js";

const JETZT_MS = 1_800_000_000_000;
const DAUER_MS = 250;
const UNERREICHBARES_LIMIT_PRO_MIN = 1000;
const KONFIG = Object.freeze({ safety: Object.freeze({ rateLimitPerMin: UNERREICHBARES_LIMIT_PRO_MIN }) });

test("Braucht Hermes 250 ms fuer die Antwort an Telnyx, nennt das Log als Dauer 250 ms", async () => {
  const log = mock.method(console, "log", () => {});
  mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
  try {
    const router = express.Router();
    installGlobalMiddleware({ app: router, config: KONFIG });
    router.post("/voice/incoming", (_req, res) => {
      mock.timers.tick(DAUER_MS);
      res.send("ok");
    });
    await mitRoutenServer(router, async (url) => {
      const res = await abrufMitFrist(`${url}/voice/incoming`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "CallSid=CAuhr",
      });
      assert.equal(await res.text(), "ok");
    });
    const ausgaben = log.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
    const zeilen = ausgaben.filter((zeile) => zeile.includes("[voice-antwort]"));
    assert.equal(zeilen.length, 1, zeilen.join("\n"));
    assert.ok(zeilen[0].split(" ").includes(`ms=${DAUER_MS}`), zeilen[0]);
  } finally {
    mock.timers.reset();
    log.mock.restore();
  }
});

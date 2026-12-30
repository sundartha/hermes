import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_FOUND = 302;

test('GET "/" -> 302 auf /auth/login (Landing-Redirect, kein 404/Auth-Sackgasse)', async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/`, { redirect: "manual" });
    assert.equal(res.status, HTTP_FOUND);
    assert.equal(res.headers.get("location"), "/auth/login");
  } finally {
    await srv.stop();
  }
});

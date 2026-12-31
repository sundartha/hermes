import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_FOUND = 302;
const HTTP_NOT_FOUND = 404;

const EXTERN = { "X-Forwarded-For": "203.0.113.9" };

test("AUTH-P7-3: die sieben Umleitungen", async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const ERWARTUNG = [
      ["/login", "/auth/login"],
      ["/signin", "/auth/login"],
      ["/sign-in", "/auth/login"],
      ["/dashboard", "/app"],
      ["/account", "/app"],
      ["/portal", "/app"],
      ["/admin", "/app"],
    ];
    for (const [von, ziel] of ERWARTUNG) {
      const res = await abrufMitFrist(`${srv.localUrl}${von}`, { redirect: "manual" });
      assert.equal(res.status, HTTP_FOUND, von);
      assert.equal(res.headers.get("location"), ziel, von);
    }
    const post = await abrufMitFrist(`${srv.localUrl}/login`, { method: "POST", redirect: "manual" });
    assert.equal(post.status, HTTP_NOT_FOUND, "POST /login bleibt 404 (GET-only)");
    const admin = await abrufMitFrist(`${srv.localUrl}/api/admin/tenants`, {
      redirect: "manual",
      headers: EXTERN,
    });
    assert.notEqual(admin.status, HTTP_FOUND, "/admin-Umleitung beschattet /api/admin/* nicht");
  } finally {
    await srv.stop();
  }
});

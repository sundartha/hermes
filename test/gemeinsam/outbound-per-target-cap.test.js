import { after, test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const TARGET_A = "+4915112345678";
const TARGET_B = "+4915187654321";
const abgelehnt = await starteAblehnendeAttrappe(400, "cap", [BOOTSTRAP_TENANT_ID]);
after(() => abgelehnt.close());

const postCall = (url, to) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" }),
  });

test("per-Target-Cap: 3x dasselbe Ziel ok, 4. -> 429; anderes Ziel frei", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abgelehnt.env, ALLOWED_COUNTRY_CODES: "*", PER_TARGET_CALL_CAP: "3" },
  });
  try {
    for (let i = 1; i <= 3; i++) {
      const res = await postCall(srv.localUrl, TARGET_A);
      assert.equal(res.status, 502, `Call ${i} passiert das Gate (Anbieter lehnt ab -> 502)`);
    }
    await t.test("4. Call aufs selbe Ziel -> 429 grund=ziel_limit", async () => {
      const res = await postCall(srv.localUrl, TARGET_A);
      assert.equal(res.status, 429, "Cap (3) erreicht -> 429 VOR Dial");
      assert.equal((await res.json()).error, "ziel_limit", "per-Target-Sperre nennt in error die Kennung ziel_limit");
    });
    await t.test("anderes Ziel unberuehrt -> passiert (502)", async () => {
      const res = await postCall(srv.localUrl, TARGET_B);
      assert.equal(res.status, 502, "anderes Ziel hat eigenen Zaehler");
    });
  } finally {
    await srv.stop();
  }
});

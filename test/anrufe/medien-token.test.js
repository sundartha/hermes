import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const TOKEN_LAENGE = 32;

const HTTP_OK = 200;

const TOKEN = "a".repeat(TOKEN_LAENGE);
const CALL_ID = "call_test1";

test("streamToken erscheint in keiner API-Antwort (Regel 4)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({ calls: [seedCall({ id: CALL_ID, streamToken: TOKEN })] }),
  });
  try {
    for (const path of ["/api/state", `/api/calls/${CALL_ID}`]) {
      const res = await abrufMitFrist(`${srv.localUrl}${path}`);
      assert.equal(res.status, HTTP_OK);
      const body = JSON.stringify(await res.json());
      assert.ok(body.includes(CALL_ID), `${path} liefert den gesaeten Anruf nicht`);
      assert.ok(!body.includes(TOKEN), `${path} leakt den Token-Wert`);
      assert.ok(!body.includes("streamToken"), `${path} leakt das Feld streamToken`);
    }
  } finally {
    await srv.stop();
  }
});

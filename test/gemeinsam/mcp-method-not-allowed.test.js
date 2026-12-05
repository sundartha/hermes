import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

for (const method of ["GET", "DELETE"]) {
  test(`${method} /mcp -> 405 (stateless: POST only)`, async () => {
    const srv = await starteHermesAufPglite();
    try {
      const res = await abrufMitFrist(`${srv.localUrl}/mcp`, { method });
      assert.equal(res.status, 405);
      assert.deepEqual(await res.json(), { error: "POST only (stateless transport)" });
    } finally {
      await srv.stop();
    }
  });
}

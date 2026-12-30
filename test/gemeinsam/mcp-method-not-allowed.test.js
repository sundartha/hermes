import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

let hermes;

before(async () => {
  hermes = await starteHermesAufTestdatenbank();
});

after(() => hermes?.stop());

for (const method of ["GET", "DELETE"]) {
  test(`${method} /mcp -> 405 (stateless: POST only)`, async () => {
    const res = await abrufMitFrist(`${hermes.localUrl}/mcp`, { method });
    assert.equal(res.status, 405);
    assert.deepEqual(await res.json(), { error: "POST only (stateless transport)" });
  });
}

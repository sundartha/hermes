import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const TO = "+4915112345678";
const post = (url) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TO, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
const outbound = async (srv) => (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound");

test("OUTBOUND_FROZEN=true lehnt jeden ausgehenden Anruf mit 403 ab, und die gewählte Nummer steht nicht im Protokoll", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { OUTBOUND_FROZEN: "true" } });
  try {
    const res = await post(srv.localUrl);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "frozen", "error ist die Kennung des Sperrgrunds");
    assert.equal((await outbound(srv)).length, 0, "Kill-Switch VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
  assert.equal((srv.stdout + srv.stderr).includes(TO.slice(1)), false, "die volle Nummer steht im Protokoll");
});

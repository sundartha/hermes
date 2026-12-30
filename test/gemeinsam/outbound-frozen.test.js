import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";
import { maskNumber } from "../../src/utils/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const TO = "+4915112345678";
const sternImMuster = (text) => text.replace(/\*/g, "\\*");
const post = (url, to = TO) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
const outbound = async (srv) => (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound");

test("OUTBOUND_FROZEN=true sperrt jeden Outbound sofort (403, kein Originate)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { OUTBOUND_FROZEN: "true" } });
  try {
    const res = await post(srv.localUrl);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "frozen", "error ist die Kennung des Sperrgrunds");
    assert.equal((await outbound(srv)).length, 0, "Kill-Switch VOR createCall -> kein Call");
    await srv.warteBis(t, () => new RegExp(`\\[audit\\] place_call_denied ip=\\S+ to=${sternImMuster(maskNumber(TO))} grund=frozen`).test(srv.stdout));
    assert.equal(srv.stdout.includes(TO.slice(1)), false);
  } finally {
    await srv.stop();
  }
});

test("OUTBOUND_FROZEN default (false): Owner erreicht den Originate (Pfad 2, 500)", async () => {
  const abbrechend = await starteAbbrechendeAttrappe("frozen", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufTestdatenbank({ env: abbrechend.env });
  try {
    assert.equal((await post(srv.localUrl)).status, 500);
  } finally {
    await srv.stop();
    await abbrechend.close();
  }
});

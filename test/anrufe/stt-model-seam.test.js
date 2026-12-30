import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STT_PROFILE } from "../../src/begriffe/stt-profile.ts";

const HTTP_OK = 200;

test("E: ungueltiges STT_PROFILE -> Boot verweigert (exit 1), nennt die Variable", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env: { STT_PROFILE: "nova3" } });
  assert.equal(code, 1);
  assert.match(output, /\[boot\] Start abgebrochen/);
  assert.match(output, /STT_PROFILE/);
  assert.doesNotMatch(output, /Gateway laeuft/);
});

test("E Gegenprobe: derselbe Aufbau mit gueltigem STT_PROFILE startet Hermes", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { STT_PROFILE: STT_PROFILE.ACCURATE } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, HTTP_OK);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
  } finally {
    await srv.stop();
  }
});

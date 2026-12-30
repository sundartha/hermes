import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ALARMNUMMER_ZIFFERN = "491234567890";

test("Ist eine Alarmnummer eingestellt, startet Hermes und die Nummer steht nirgends im Startprotokoll", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { PLATFORM_ALERT_SMS_TO: `+${ALARMNUMMER_ZIFFERN}` } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.notEqual(srv.stdout, "", "das Startprotokoll ist mitgeschnitten");
    assert.ok(!srv.stdout.includes(ALARMNUMMER_ZIFFERN), "die Alarmnummer steht im Startprotokoll");
  } finally {
    await srv.stop();
  }
});

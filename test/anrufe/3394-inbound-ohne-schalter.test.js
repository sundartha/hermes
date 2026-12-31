import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";

const PASSWORT_MIT_31_ZEICHEN = "erfundenes-passwort-".padEnd(31, "p");
const TOKEN_MIT_31_ZEICHEN = "erfundenes-token-".padEnd(31, "t");

test("Mit unvollständigem Zugang für eingehende Anrufe startet Hermes nicht und nennt dem Betreiber jeden Mangel, aber keinen geheimen Wert", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: {
      ELEVENLABS_INBOUND_SIP_USER: "",
      ELEVENLABS_INBOUND_SIP_PASSWORD: PASSWORT_MIT_31_ZEICHEN,
      ELEVENLABS_INIT_WEBHOOK_TOKEN: TOKEN_MIT_31_ZEICHEN,
    },
  });
  assert.equal(code, 1);
  assert.match(output, /Start abgebrochen/);
  assert.match(output, /ELEVENLABS_INBOUND_SIP_USER fehlt/);
  assert.match(output, /ELEVENLABS_INBOUND_SIP_PASSWORD zu kurz/);
  assert.match(output, /ELEVENLABS_INIT_WEBHOOK_TOKEN zu kurz/);
  assert.equal(output.includes(PASSWORT_MIT_31_ZEICHEN), false, "das SIP-Passwort steht in der Ausgabe");
  assert.equal(output.includes(TOKEN_MIT_31_ZEICHEN), false, "das Init-Token steht in der Ausgabe");
});

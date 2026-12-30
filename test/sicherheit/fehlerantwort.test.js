import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_SERVER_ERROR = 500;
const PHONE = "+4915112345678";
const SUBSCRIBER_DIGITS = "15112345678";
const BROKEN_ESCAPE = "%E0%A4%A";
const LOGGED_ERROR_KIND = "URIError";
const ZEITGRENZE_MS = 120_000;
const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-sg13-schluessel-darf-nie-raus",
  ELEVENLABS_TOOL_TOKEN: "sg13-werkzeug-token-darf-nie-raus",
};

const hermes = {};

before(async () => {
  hermes.srv = await starteHermesAufTestdatenbank({ env: SECRETS });
});

after(async () => {
  await hermes.srv?.stop();
});

function kaputtKodierteAdresse() {
  return abrufMitFrist(`${hermes.srv.localUrl}/api/calls/${PHONE}${BROKEN_ESCAPE}`);
}

test("SG-13 Fehlerantwort enthält weder Schlüssel noch volle Telefonnummer", async () => {
  const res = await kaputtKodierteAdresse();
  const body = await res.text();

  for (const secret of [SUBSCRIBER_DIGITS, ...Object.values(SECRETS)]) {
    assert.equal(body.includes(secret), false, secret);
  }
  assert.equal(res.status, HTTP_SERVER_ERROR);
  assert.deepEqual(JSON.parse(body), { error: "internal_error" });
});

test("SG-13 Server-Log enthält keine volle Telefonnummer aus einer kaputt kodierten Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const beginn = hermes.srv.stdout.length;
  await kaputtKodierteAdresse();

  const log = await hermes.srv.warteBis(t, () => {
    const neu = hermes.srv.stdout.slice(beginn);
    return neu.includes(LOGGED_ERROR_KIND) && neu;
  });

  assert.equal(log.includes(SUBSCRIBER_DIGITS), false);
});

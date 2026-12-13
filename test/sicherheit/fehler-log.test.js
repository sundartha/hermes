import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const PHONE = "+4915112345678";
const SUBSCRIBER_DIGITS = "15112345678";
const BROKEN_ESCAPE = "%E0%A4%A";
const LOGGED_ERROR_KIND = "URIError";
const ZEITGRENZE_MS = 120_000;

const hermes = {};

before(async () => {
  hermes.srv = await starteHermesAufPglite();
});

after(async () => {
  await hermes.srv?.stop();
});

function logLinesSince(t, offset) {
  return hermes.srv.warteBis(t, () => {
    const log = hermes.srv.stdout.slice(offset);
    return log.includes(LOGGED_ERROR_KIND) && log;
  });
}

test("SG-13 Server-Log enthält keine volle Telefonnummer aus einer kaputt kodierten Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const offset = hermes.srv.stdout.length;
  await abrufMitFrist(`${hermes.srv.localUrl}/api/calls/${PHONE}${BROKEN_ESCAPE}`);

  const log = await logLinesSince(t, offset);

  assert.equal(log.includes(SUBSCRIBER_DIGITS), false);
});

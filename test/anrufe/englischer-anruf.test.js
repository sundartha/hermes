import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, OWNER_TEST_NUMBER, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { gesprocheneSaetze, inhaberVon } from "../helpers/gesprochene-saetze.js";
import { LOCALES } from "../../src/i18n/locales.ts";

async function postElRueckfallDerLetztenAnrufs(srv) {
  const { calls } = await srv.leseSpeicher();
  const callId = calls.at(-1).id;
  return abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }),
  });
}

const GESPEICHERTE_SPRACHE = "de";

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function starteMitGespeicherterSprache(optionen) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, GESPEICHERTE_SPRACHE]);
    assert.equal(rows.length, 1, `Einstellung ${GESPEICHERTE_SPRACHE} ist fuer ${BOOTSTRAP_TENANT_ID} gespeichert`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

test("Inbound-Greeting ist englisch, auch fuer einen Tenant mit Einstellung de (ex PROMPT-03)", async () => {
  const srv = await starteMitGespeicherterSprache({ seed: seedState() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({
        CallSid: "CAprompt03",
        From: "+15005550101",
        To: OWNER_TEST_NUMBER.e164,
      }),
    });
    assert.match(await res.text(), /<Dial/);
    const body = await (await postElRueckfallDerLetztenAnrufs(srv)).text();
    const inhaber = await inhaberVon(srv, BOOTSTRAP_TENANT_ID);
    assert.deepEqual(
      gesprocheneSaetze(body),
      [LOCALES.en.inboundFehlersatz(inhaber)],
      `Inbound startet auf en, auch fuer einen Tenant mit Einstellung ${GESPEICHERTE_SPRACHE}: ${body}`,
    );
  } finally {
    await srv.stop();
  }
});

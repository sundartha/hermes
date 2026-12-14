import assert from "node:assert/strict";
import { test } from "node:test";
import {
  seedState,
  OWNER_TEST_FIRST_NAME,
  OWNER_TEST_NUMBER,
  TELNYX_TEST_SIGNATURE_HEADERS,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { stimmeDerAnsage } from "../helpers/gesprochene-saetze.js";

async function postElRueckfallDerLetztenAnrufs(srv) {
  const { calls } = await srv.leseSpeicher();
  const callId = calls.at(-1).id;
  return abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }),
  });
}

const TENANT_B = "B";
const ENGLISCHE_AZURE_STIMME = "Azure.en-GB-SoniaNeural";
const B_NUMBER = "+4915255555555";

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";

async function starteMitNummernsprache(optionen, { nummer, sprache }) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(NUMMERNSPRACHE_SQL, [nummer, sprache]);
    assert.equal(rows.length, 1, `Nummer ${nummer} traegt die Sprache ${sprache}`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

function seedWithB() {
  return seedState({
    tenants: [{ id: TENANT_B, status: "active", ownerName: "Maria" }],
    numbers: [
      {
        id: "num_b",
        e164: B_NUMBER,
        tenantId: TENANT_B,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
  });
}

test("Inbound auf Tenant-B-Nummer -> Begruessung nennt B's ownerName", async () => {
  const srv = await starteHermesAufPglite({ seed: seedWithB() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAb", From: "+4915112345678", To: B_NUMBER }),
    });
    assert.equal(res.status, HTTP_OK);
    assert.match(await res.text(), /<Dial/);
    assert.match(await (await postElRueckfallDerLetztenAnrufs(srv)).text(), /Maria/);
  } finally {
    await srv.stop();
  }
});

test("Inbound auf Owner-Nummer -> Begruessung nennt weiter Jonas (byte-identisch)", async () => {
  const srv = await starteHermesAufPglite({ seed: seedWithB() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({
        CallSid: "CAo",
        From: "+4915112345678",
        To: OWNER_TEST_NUMBER.e164,
      }),
    });
    assert.equal(res.status, HTTP_OK);
    assert.match(await res.text(), /<Dial/);
    assert.match(await (await postElRueckfallDerLetztenAnrufs(srv)).text(), new RegExp(OWNER_TEST_FIRST_NAME));
  } finally {
    await srv.stop();
  }
});

const TELNYX_HEADERS = { "telnyx-signature-ed25519": "sig", "telnyx-timestamp": "1" };
async function inbound(srv, { callSid }) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: TELNYX_HEADERS,
    body: new URLSearchParams({ CallSid: callSid, From: "+4915112345678", To: B_NUMBER }),
  });
  assert.equal(res.status, HTTP_OK);
  assert.match(await res.text(), /<Dial/);
  return (await postElRueckfallDerLetztenAnrufs(srv)).text();
}

test("Ohne ElevenLabs-Env: Telnyx-Inbound bleibt byte-identisch auf dem Azure-Bestand", async () => {
  const srv = await starteMitNummernsprache({ seed: seedWithB() }, { nummer: B_NUMBER, sprache: "de" });
  try {
    const xml = await inbound(srv, { callSid: "CAel3" });
    assert.equal(stimmeDerAnsage(xml), ENGLISCHE_AZURE_STIMME, `Azure-Stimme der Eingangssprache en: ${xml}`);
    assert.doesNotMatch(xml, /ElevenLabs/, "Gate aus -> kein ElevenLabs-Attribut");
  } finally {
    await srv.stop();
  }
});

const HTTP_OK = 200;

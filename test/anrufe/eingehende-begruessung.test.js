import assert from "node:assert/strict";
import { test } from "node:test";
import {
  seedState,
  OWNER_TEST_NUMBER,
  TELNYX_TEST_SIGNATURE_HEADERS,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { gesprocheneSaetze, stimmeDerAnsage } from "../helpers/gesprochene-saetze.js";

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
const B_NUMBER = "+4915255555555";

const KUNDE_B_AKTIV = [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", werte: [TENANT_B] }];

function seedWithB() {
  return seedState({
    tenants: [{ id: TENANT_B, status: "active", ownerName: "Maria", ...kontingentSaat() }],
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
  const srv = await starteHermesAufTestdatenbank({ seed: seedWithB(), vorStart: KUNDE_B_AKTIV });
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

test("Faellt ElevenLabs bei einem Anruf auf der Nummer von Jonas aus, hoert der Anrufer dessen Namen und die Bitte, spaeter anzurufen, in der englischen Azure-Stimme", async () => {
  const srv = await starteHermesAufTestdatenbank({ seed: seedWithB(), vorStart: KUNDE_B_AKTIV });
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
    const xml = await (await postElRueckfallDerLetztenAnrufs(srv)).text();
    assert.deepEqual(gesprocheneSaetze(xml), [
      "This is Jonas Beispiel's AI assistant. A technical error has occurred, please call again later.",
    ]);
    assert.equal(stimmeDerAnsage(xml), "Azure.en-GB-SoniaNeural");
  } finally {
    await srv.stop();
  }
});

const HTTP_OK = 200;

import { test } from "node:test";
import assert from "node:assert/strict";

import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, TELNYX_TEST_TENANT_NUMBER, postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const AGENT_ID = "agent_5789";
const OWNER_NAME = "Jonas";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;

const ENV = {
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
  ELEVENLABS_AGENT_ID: AGENT_ID,
};

function seedMitKontoDe() {
  const seed = seedWithTelnyxNumber();
  return seed;
}

async function starte({ mitNeustart }) {
  const srv = await starteHermesAufPglite({ env: ENV, seed: seedMitKontoDe() });
  if (!mitNeustart) return srv;
  return srv.neustart();
}

async function agentNachVoiceEingang({ mitNeustart }) {
  const srv = await starte({ mitNeustart });
  try {
    const res = await postTelnyxIncoming(srv, { callSid: "CA5789" });
    assert.equal(res.status, HTTP_OK);
    const token = (await res.text()).match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))[1];
    const init = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
      body: JSON.stringify({
        agent_id: AGENT_ID,
        conversation_id: "conv_5789",
        called_number: TELNYX_TEST_TENANT_NUMBER,
        sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token },
      }),
    });
    assert.equal(init.status, HTTP_OK, await init.clone().text());
    return (await init.json()).conversation_config_override.agent;
  } finally {
    await srv.stop();
  }
}

test("5789: Anruf ueber /voice, Konto de, Nummer ohne Sprache -> agent.language en", async () => {
  const agent = await agentNachVoiceEingang({ mitNeustart: false });
  assert.equal(agent.language, "en", "eingehender Anruf startet auf Englisch");
  assert.equal(agent.first_message, LOCALES.en.inboundEroeffnung(OWNER_NAME), "englische Eroeffnung");
});

test("5789: Anruf ueber /voice nach einem Neustart, Konto de, Nummer ohne Sprache -> agent.language en", async () => {
  const agent = await agentNachVoiceEingang({ mitNeustart: true });
  assert.equal(agent.language, "en", "eingehender Anruf startet auch nach einem Neustart auf Englisch");
  assert.equal(agent.first_message, LOCALES.en.inboundEroeffnung(OWNER_NAME), "englische Eroeffnung");
});

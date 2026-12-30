import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_OUTBOUND_SCHLUESSEL_BEISPIEL, VERGLEICH_ELEVENLABS_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { initInhaltAufTestdatenbank } from "../anrufe/init-inhalt-testdatenbank.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  postTelnyxIncoming,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const MANDANT = "owner";
const AUFTRAGGEBER = /Jonas/;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";

const STAGING = Object.freeze({
  PUBLIC_URL: "https://staging.agent.test",
  ELEVENLABS_AGENT_ID: "agent_begruessung_staging",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_begruessung_staging",
  ELEVENLABS_API_KEY: EL_OUTBOUND_SCHLUESSEL_BEISPIEL,
  ELEVENLABS_ENVIRONMENT: "staging",
});

const LIVE = Object.freeze({
  PUBLIC_URL: "https://live.agent.test",
  ELEVENLABS_AGENT_ID: "agent_begruessung_live",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_begruessung_live",
  ELEVENLABS_API_KEY: VERGLEICH_ELEVENLABS_SCHLUESSEL,
  ELEVENLABS_ENVIRONMENT: "production",
});

const starteSeite = async (seite) => ({
  seite,
  srv: await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_INBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ...EL_INBOUND_ACCESS_BOOT_ENV,
      ...vorspannMandantenUmgebung([MANDANT]),
      ...seite,
    },
    seed: seedWithTelnyxNumber(),
  }),
});

let starts = [];
let staging;
let live;
before(
  async () => {
    starts = [starteSeite(STAGING), starteSeite(LIVE)];
    [staging, live] = await Promise.all(starts);
  },
  { timeout: ZEITGRENZE_MS },
);
after(async () => {
  const gestartet = (await Promise.allSettled(starts)).filter(({ status }) => status === "fulfilled");
  await Promise.all(gestartet.map(({ value }) => value.srv.stop()));
});

async function eingehenderStart({ seite, srv }) {
  const angenommen = await postTelnyxIncoming(srv, { callSid: "CAbegruessung" });
  assert.equal(angenommen.status, HTTP_OK);
  await angenommen.text();
  const { streamToken } = (await srv.leseSpeicher()).calls.find((anruf) => anruf.direction === "inbound");
  const koerper = {
    ...initBindungsKoerper({ bindung: streamToken, agentId: seite.ELEVENLABS_AGENT_ID, conversationId: "conv_begruessung" }),
    called_number: TELNYX_TEST_TENANT_NUMBER,
  };
  const init = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(koerper),
  });
  const text = await init.text();
  assert.equal(init.status, HTTP_OK, text);
  const { language, first_message } = JSON.parse(text).conversation_config_override.agent;
  return { language, first_message };
}

async function ausgehenderStart({ seite, srv }, sprache) {
  const gestartet = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: "+4915112340095", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", sprache), language: sprache }),
  });
  const { callId } = await gestartet.json();
  const inhalt = await initInhaltAufTestdatenbank(srv, { callId, agentId: seite.ELEVENLABS_AGENT_ID });
  const { language, first_message } = inhalt.conversation_config_override.agent;
  return { language, first_message, eroeffnung: inhalt.dynamic_variables.eroeffnung_gesagt };
}

test("Eingehender Anrufstart: Staging- und Live-Konfiguration begruessen mit demselben first_message", async () => {
  const [aufStaging, aufLive] = await Promise.all([staging, live].map(eingehenderStart));
  assert.equal(aufStaging.language, "en", "eingehender Anruf startet auf Englisch");
  assert.match(aufStaging.first_message, AUFTRAGGEBER);
  assert.deepEqual(aufLive, aufStaging);
});

test("Ausgehender Anrufstart auf Franzoesisch: Staging- und Live-Konfiguration liefern denselben first_message und dieselbe Eroeffnung", async () => {
  const [aufStaging, aufLive] = await Promise.all([staging, live].map((start) => ausgehenderStart(start, "fr")));
  assert.equal(aufStaging.language, "fr");
  assert.match(aufStaging.eroeffnung, AUFTRAGGEBER);
  assert.equal(aufStaging.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  assert.deepEqual(aufLive, aufStaging);
});

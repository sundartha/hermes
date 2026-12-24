import assert from "node:assert/strict";
import { test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { elInboundInitSpawnEnv, initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  postTelnyxIncoming,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const AGENT_ID = "agent_begruessung_nach_anmeldung";
const BETREIBER = { sub: "sub-betreiber-begruessung", email: "betreiber@begruessung.invalid", sitzung: "sitzung-betreiber-begruessung" };
const GESPEICHERTE_NUMMER = "+4915100000009";
const NUR_EINGEGEBENE_NUMMER = "+4915112345678";
const GESPEICHERTER_NAME = /Grace Hopper/;
const HINWEIS_TRANSKRIPTION = /transcribed/i;

const umgebung = () => ({
  ...elInboundInitSpawnEnv(AGENT_ID),
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.begruessung.invalid",
  ADMIN_EMAILS: BETREIBER.email,
  MAX_NUMBERS_PER_TENANT: "3",
  MAX_NUMBERS: "9",
  INBOUND_OWNER_GREETING_ENABLED: "true",
  INBOUND_OWNER_GREETING_TENANT_IDS: BOOTSTRAP_TENANT_ID,
});

const starteMitKundeOhneNamenUndNummer = () =>
  starteHermesAufPglite({
    env: umgebung(),
    seed: seedWithTelnyxNumber(),
    vorStart: [
      { text: "UPDATE tenant SET owner_name = NULL, first_name = NULL, private_number = NULL WHERE id = $1", werte: [BOOTSTRAP_TENANT_ID] },
    ],
  });

const andererServerSpeichertNameUndNummer = (srv) =>
  srv.sql("UPDATE tenant SET owner_name = 'Grace Hopper', first_name = 'Grace', private_number = $2 WHERE id = $1", [
    BOOTSTRAP_TENANT_ID,
    GESPEICHERTE_NUMMER,
  ]);

async function betreiberCookie(srv) {
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'admin')", [
    BETREIBER.sub,
    BOOTSTRAP_TENANT_ID,
    BETREIBER.email,
  ]);
  await srv.sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [
    BETREIBER.sitzung,
    BETREIBER.sub,
    BOOTSTRAP_TENANT_ID,
  ]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(BETREIBER.sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function meldeKundenAn(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/onboard`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: await betreiberCookie(srv) },
    body: JSON.stringify({
      tenantId: BOOTSTRAP_TENANT_ID,
      firstName: "Ada",
      lastName: "Lovelace",
      privateNumber: NUR_EINGEGEBENE_NUMMER,
      country: "DE",
    }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

async function ersterSatzFuer(srv, { von, kennung }) {
  const eingang = await postTelnyxIncoming(srv, { callSid: `CA${kennung}`, from: von });
  const texml = await eingang.text();
  assert.equal(eingang.status, HTTP_OK, texml);
  const bindung = texml.match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))?.[1];
  assert.ok(bindung, `der Anruf geht an den Sprachagenten: ${texml}`);
  const init = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    },
    body: JSON.stringify({
      ...initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId: `conv_${kennung}` }),
      called_number: TELNYX_TEST_TENANT_NUMBER,
    }),
  });
  const antwort = await init.text();
  assert.equal(init.status, HTTP_OK, antwort);
  const { agent } = JSON.parse(antwort).conversation_config_override;
  return agent.first_message;
}

test("Begrüßung nach einer Anmeldung: Name und eigene Nummer, die ein anderer Server schon gespeichert hat, gelten vor den Angaben aus der Anmeldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteMitKundeOhneNamenUndNummer();
  try {
    await andererServerSpeichertNameUndNummer(srv);
    await meldeKundenAn(srv);

    await t.test("wer von der nur eingegebenen Nummer anruft, ist ein Fremder und hört den gespeicherten Namen und den Hinweis auf die Transkription", async () => {
      const satz = await ersterSatzFuer(srv, { von: NUR_EINGEGEBENE_NUMMER, kennung: "fremder" });
      assert.match(satz, GESPEICHERTER_NAME);
      assert.match(satz, HINWEIS_TRANSKRIPTION);
    });

    await t.test("wer von der gespeicherten Nummer anruft, wird als Besitzer begrüßt", async () => {
      const satz = await ersterSatzFuer(srv, { von: GESPEICHERTE_NUMMER, kennung: "besitzer" });
      assert.match(satz, /\bAI\b/, "auch der Besitzer hört, dass eine KI spricht");
      assert.doesNotMatch(satz, /Hopper|Lovelace/, "nur die Begrüßung für Fremde nennt den vollen Namen des Besitzers");
      assert.doesNotMatch(satz, HINWEIS_TRANSKRIPTION);
    });
  } finally {
    await srv.stop();
  }
});

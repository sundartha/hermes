import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

Object.assign(process.env, {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
});

const { starteHermesImTestprozess } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kv2.invalid", vorspannWahlAbgelehnt: true });
const { KOSTENPROFIL } = await import("../../src/begriffe/kostenarten.ts");
const { EL_CALL_BINDING_SIP_HEADER } = await import("../../src/elevenlabs/inbound-sip-uri.ts");
const { INIT_TOKEN_HEADER, ELEVENLABS_INIT_PATH } = await import("../../src/begriffe/anrufe.ts");
const { H7C2B4B2_BINDUNGS_TOKEN } = await import("../gemeinsam/erfundene-geheimnisse.js");
const { EL_INBOUND_ACCESS_BOOT_ENV } = await import("../helpers.js");
const { BOOTSTRAP_TENANT_ID, makePgStore } = await import("../pg-helpers.js");

const HTTP_OK = 200;
const ABSENDER = "+4930555000330";
const ZIEL_PORTUGAL = "+351912345678";
const KI_HINWEIS_DE = /KI-Assistent/;
const KI_HINWEIS_EN = /AI assistant/;

async function mitEigenerVerbindung(arbeit) {
  const verbindung = await new pg.Pool().connect();
  try {
    return await arbeit({ query: (text, params) => verbindung.query(text, params), exec: (sql) => verbindung.query(sql) });
  } finally {
    verbindung.release();
  }
}

async function anrufEinerAnderenInstanz(ueber, bindung) {
  const runner = { withClient: mitEigenerVerbindung };
  const fremd = makePgStore(runner);
  await fremd.init();
  const call = fremd.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL_PORTUGAL, goal: "Test", openingLine: "Es geht um Folgendes: Test.", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx", ...ueber });
  Object.assign(call, {
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: "2026-11-28T10:00:00.000Z",
    streamToken: bindung,
  });
  await fremd.persistCall(call.id);
  return call;
}

async function initAntwort(hermes, bindung) {
  const antwort = await hermes.anfrage(ELEVENLABS_INIT_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      agent_id: "agent_kv2",
      conversation_id: "conv_anrufsprache_pg",
      called_number: ABSENDER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: bindung },
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}

test("anrufsprache-pg-1: ein ausdruecklich gewaehltes de an +351 hat nach dem Laden aus Postgres Pflichtsatz und agent.language de", async () => {
  const hermes = laufendesHermes();
  await anrufEinerAnderenInstanz({ language: "de", languageExplicit: true }, H7C2B4B2_BINDUNGS_TOKEN);
  const antwort = await initAntwort(hermes, H7C2B4B2_BINDUNGS_TOKEN);
  assert.equal(antwort.conversation_config_override.agent.language, "de");
  assert.match(antwort.dynamic_variables.eroeffnung, KI_HINWEIS_DE, JSON.stringify(antwort.dynamic_variables));
});

test("anrufsprache-pg-2: ohne ausdrueckliche Wahl wird der Anruf mit language en angelegt und der Pflichtsatz ist nach dem Laden aus Postgres englisch", async () => {
  const hermes = laufendesHermes();
  const call = await anrufEinerAnderenInstanz({}, `${H7C2B4B2_BINDUNGS_TOKEN}-ohne-wahl`);
  assert.equal(call.language, "en", "ein Anruf ohne Sprache wird im Speicher mit language en angelegt");
  const antwort = await initAntwort(hermes, `${H7C2B4B2_BINDUNGS_TOKEN}-ohne-wahl`);
  assert.match(antwort.dynamic_variables.eroeffnung, KI_HINWEIS_EN, `ohne ausdrueckliche Wahl kommt der englische Pflichtsatz: ${JSON.stringify(antwort.dynamic_variables)}`);
  assert.equal(antwort.conversation_config_override.agent.language, "en", "ohne ausdrueckliche Wahl spricht der Anruf Englisch");
});

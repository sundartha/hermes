import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { disclosurePrefixFor } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { calleeVon } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const OBJECTIVE = "Termin vereinbaren (eine Sprache)";
const FR_ZIEL = "+33612345678";
const PT_ZIEL = "+351912345678";

const ZEITGRENZE_MS = 120_000;
const FAHRZEUG_AGENT = "agent_fahrzeug";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

async function initInhaltAufPglite(t, srv, callId) {
  const angenommen = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-eine-sprache-${callId}`, event_type: "call.answered", payload: { call_control_id: calleeVon(callId) } } }),
  });
  assert.equal(angenommen.status, HTTP_OK);
  const stand = await srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    const anruf = zustand.calls.find((eintrag) => eintrag.id === callId);
    return (anruf?.answeredAt || anruf?.status !== "active") && zustand;
  });
  const anruf = stand.calls.find((eintrag) => eintrag.id === callId);
  assert.ok(anruf?.answeredAt, `Anruf ${callId} ist beendet, bevor er abgehoben wurde (${anruf?.failureReason ?? "ohne Grund"})`);
  const koerper = { ...initBindungsKoerper({ bindung: anruf.streamToken, agentId: FAHRZEUG_AGENT, conversationId: `conv_${callId}` }), called_number: anruf.from };
  const antwort = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(koerper),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}

async function startInhalt(t, { to, language, mandantSprache = "de" }) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const gespeichert = await srv.sql("UPDATE settings SET language = $1 WHERE tenant_id = $2 RETURNING language", [mandantSprache, BOOTSTRAP_TENANT_ID]);
    assert.deepEqual(gespeichert.rows, [{ language: mandantSprache }], "Mandantensprache steht in den Einstellungen");
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, language), ...(language === undefined ? {} : { language }) }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    return await initInhaltAufPglite(t, srv, JSON.parse(antwort).callId);
  } finally {
    await srv.stop();
  }
}

const KI_HINWEIS = Object.freeze({ de: /KI-Assistent/, fr: /assistant IA/, en: /AI assistant/ });

const gesagt = (inhalt) => inhalt.dynamic_variables.eroeffnung_gesagt;

describe("eine Sprache je Anruf: Offenlegung und Gespraech folgen der Anrufsprache, nicht dem Land der Nummer", () => {
  const UNTERSTUETZT = [
    { name: "fr an eine +49-Nummer", language: "fr", to: TELNYX_TEST_PEER_NUMBER },
    { name: "en an eine +49-Nummer", language: "en", to: TELNYX_TEST_PEER_NUMBER },
    { name: "en an eine +33-Nummer", language: "en", to: FR_ZIEL },
    { name: "fr-CA an eine +49-Nummer", language: "fr-CA", to: TELNYX_TEST_PEER_NUMBER, erwartet: "fr" },
  ];
  for (const fall of UNTERSTUETZT)
    it(`${fall.name}: Pflichtsatz und agent.language in der Anrufsprache`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const inhalt = await startInhalt(t, fall);
      const sprache = fall.erwartet ?? fall.language;
      assert.equal(inhalt.conversation_config_override.agent.language, sprache);
      assert.match(gesagt(inhalt), KI_HINWEIS[sprache], JSON.stringify(gesagt(inhalt)));
    });

  const OHNE_TEXT = [
    { name: "pt an eine +49-Nummer", language: "pt", erwartet: "pt" },
    { name: "ar an eine +49-Nummer", language: "ar", erwartet: "ar" },
    { name: "ja an eine +49-Nummer", language: "ja", erwartet: "ja" },
  ];
  for (const fall of OHNE_TEXT)
    it(`${fall.name}: der Anbieter bekommt die Anrufsprache, der Pflichtsatz kommt einmal auf Englisch, nie auf Deutsch`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const inhalt = await startInhalt(t, { to: TELNYX_TEST_PEER_NUMBER, language: fall.language });
      assert.equal(inhalt.conversation_config_override.agent.language, fall.erwartet);
      assert.ok(gesagt(inhalt).startsWith(disclosurePrefixFor("en")), JSON.stringify(gesagt(inhalt)));
    });

  it("pt-BR an eine +49-Nummer: der Anbieter bekommt den primaeren Sprachcode pt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await startInhalt(t, { to: TELNYX_TEST_PEER_NUMBER, language: "pt-BR" });
    assert.equal(inhalt.conversation_config_override.agent.language, "pt");
  });

  const AUSDRUECKLICH_DE = [
    { name: "de an eine +351-Nummer bei Mandantensprache en", to: PT_ZIEL, mandantSprache: "en" },
    { name: "de an eine +33-Nummer bei Mandantensprache en", to: FR_ZIEL, mandantSprache: "en" },
  ];
  for (const fall of AUSDRUECKLICH_DE)
    it(`${fall.name}: Pflichtsatz und agent.language auf de`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const inhalt = await startInhalt(t, { ...fall, language: "de" });
      assert.equal(inhalt.conversation_config_override.agent.language, "de");
      assert.match(gesagt(inhalt), KI_HINWEIS.de, JSON.stringify(gesagt(inhalt)));
    });

  it("ohne Anrufsprache folgt der Pflichtsatz nicht der Landessprache der Nummer, sondern dem Rueckfall Englisch", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await startInhalt(t, { to: FR_ZIEL });
    assert.match(gesagt(inhalt), KI_HINWEIS.en, `ohne Anrufsprache kommt der englische Pflichtsatz: ${JSON.stringify(gesagt(inhalt))}`);
    assert.equal(inhalt.conversation_config_override.agent.language, "en", "ohne Anrufsprache spricht der Anruf Englisch");
  });

  it("ohne Anrufsprache bei Mandantensprache de an eine +49-Nummer: Pflichtsatz und agent.language in derselben Sprache en", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await startInhalt(t, { to: TELNYX_TEST_PEER_NUMBER, mandantSprache: "de" });
    assert.equal(inhalt.conversation_config_override.agent.language, "en", "die gespeicherte Mandantensprache bestimmt die Anrufsprache nicht, es gilt der Rueckfall Englisch");
    assert.match(gesagt(inhalt), KI_HINWEIS.en, `ohne Anrufsprache kommt der englische Pflichtsatz: ${JSON.stringify(gesagt(inhalt))}`);
  });
});

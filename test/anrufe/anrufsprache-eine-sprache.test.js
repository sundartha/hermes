import assert from "node:assert/strict";
import { test } from "node:test";

import { callLocaleOf } from "../../src/elevenlabs/call-locale.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const OBJECTIVE = "Termin vereinbaren (eine Sprache)";
const AUFTRAGGEBER = "Erika Beispiel";

const FAELLE = [
  { language: "fr", gespraech: "fr", begruessung: "fr" },
  { language: "fr-CA", gespraech: "fr", begruessung: "fr" },
  { language: "en", gespraech: "en", begruessung: "en" },
  { language: "de", gespraech: "de", begruessung: "de" },
  { language: undefined, gespraech: "en", begruessung: "en" },
  { language: null, gespraech: "en", begruessung: "en" },
  { language: "", gespraech: "en", begruessung: "en" },
  { language: "ja", gespraech: "ja", begruessung: "en" },
  { language: "ar", gespraech: "ar", begruessung: "en" },
  { language: "es", gespraech: "es", begruessung: "en" },
  { language: "pt", gespraech: "pt", begruessung: "en" },
  { language: "pt-BR", gespraech: "pt", begruessung: "en" },
];

for (const { language, gespraech, begruessung } of FAELLE)
  test(`Anrufsprache ${language || `nicht gewählt (${JSON.stringify(language)})`}: Der Agent spricht ${gespraech}, die Begrüßung ist auf ${begruessung}`, () => {
    const { providerLanguage, language: texte } = callLocaleOf({ call: { language } });
    assert.deepEqual({ gespraech: providerLanguage, begruessung: texte }, { gespraech, begruessung });
  });

for (const language of ["de", "en", "fr", "es", undefined])
  test(`Anrufsprache ${language ?? "nicht gewählt"}: Der Agent spricht mit der einen Hermes-Stimme`, () => {
    assert.equal(callLocaleOf({ call: { language } }).voiceId, "cqPdIo76zSHFDcSZpFov");
  });

test("Ein Anruf auf Japanisch an eine deutsche Nummer: Der Agent spricht Japanisch, der KI-Hinweis kommt auf Englisch und nennt den Auftraggeber", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mandanten = vorspannMandanten({ kennung: "eine_sprache", anzahl: 1, angaben: { ownerName: AUFTRAGGEBER } });
  const srv = await starteHermesAufTestdatenbank({ env: mandanten.env, seed: seedState(mandanten.saat) });
  t.after(() => srv.stop());
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mandanten.naechster().kopf },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, "ja"), language: "ja" }),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));

  const inhalt = await initInhaltAufTestdatenbank(srv, { callId: koerper.callId, signal: t.signal });
  const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;
  assert.equal(inhalt.conversation_config_override.agent.language, "ja");
  assert.match(gesagt, /AI assistant/);
  assert.doesNotMatch(gesagt, /KI-Assistent|assistant IA/);
  assert.ok(gesagt.includes(AUFTRAGGEBER), `die Begrüßung nennt den Auftraggeber: ${gesagt}`);
});

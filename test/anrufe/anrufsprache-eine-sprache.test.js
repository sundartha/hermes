import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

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

const DEUTSCHLAND = TELNYX_TEST_PEER_NUMBER;
const FRANKREICH = "+33612345678";
const PORTUGAL = "+351912345678";
const BRASILIEN = "+5511912345678";
const JAPAN = "+819012345678";
const USA = "+15125550143";

const KI_HINWEIS = Object.freeze({ de: /KI-Assistent/, fr: /assistant IA/, en: /AI assistant/ });

const FAELLE = [
  { name: "fr an eine deutsche Nummer", language: "fr", to: DEUTSCHLAND, gespraech: "fr", begruessung: "fr" },
  { name: "fr-CA an eine deutsche Nummer", language: "fr-CA", to: DEUTSCHLAND, gespraech: "fr", begruessung: "fr" },
  { name: "en an eine deutsche Nummer", language: "en", to: DEUTSCHLAND, gespraech: "en", begruessung: "en" },
  { name: "en an eine französische Nummer", language: "en", to: FRANKREICH, gespraech: "en", begruessung: "en" },
  { name: "de an eine französische Nummer", language: "de", to: FRANKREICH, gespraech: "de", begruessung: "de" },
  { name: "de an eine portugiesische Nummer", language: "de", to: PORTUGAL, gespraech: "de", begruessung: "de" },
  { name: "ohne Sprache an eine französische Nummer", to: FRANKREICH, gespraech: "en", begruessung: "en" },
  { name: "ohne Sprache an eine deutsche Nummer", to: DEUTSCHLAND, gespraech: "en", begruessung: "en" },
  { name: "ohne Sprache an eine japanische Nummer", to: JAPAN, gespraech: "en", begruessung: "en" },
  { name: "ohne Sprache an eine US-Nummer", to: USA, gespraech: "en", begruessung: "en" },
  { name: "ohne Sprache an eine brasilianische Nummer", to: BRASILIEN, gespraech: "en", begruessung: "en" },
  { name: "ja ohne Übersetzung", language: "ja", to: DEUTSCHLAND, gespraech: "ja", begruessung: "en" },
  { name: "ar ohne Übersetzung", language: "ar", to: DEUTSCHLAND, gespraech: "ar", begruessung: "en" },
  { name: "es ohne Übersetzung", language: "es", to: DEUTSCHLAND, gespraech: "es", begruessung: "en" },
  { name: "pt ohne Übersetzung", language: "pt", to: DEUTSCHLAND, gespraech: "pt", begruessung: "en" },
  { name: "pt-BR ohne Übersetzung", language: "pt-BR", to: DEUTSCHLAND, gespraech: "pt", begruessung: "en" },
];

describe("Begrüßung und Gespräch folgen der gewählten Anrufsprache, nie dem Land der Nummer", () => {
  const mandanten = vorspannMandanten({ kennung: "eine_sprache", anzahl: FAELLE.length, angaben: { ownerName: AUFTRAGGEBER } });
  let srv;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env },
      seed: seedState(mandanten.saat),
    });
  });

  after(() => srv?.stop());

  async function anrufInhalt(t, { to, language }) {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...mandanten.naechster().kopf },
      body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, language), language }),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, text);
    return initInhaltAufTestdatenbank(srv, { callId: JSON.parse(text).callId, signal: t.signal });
  }

  for (const { name, language, to, gespraech, begruessung } of FAELLE)
    it(`${name}: Gespräch auf ${gespraech}, KI-Hinweis auf ${begruessung}`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const inhalt = await anrufInhalt(t, { to, language });
      const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;
      assert.equal(inhalt.conversation_config_override.agent.language, gespraech, "Sprache, die der Agent spricht");
      assert.ok(gesagt.includes(AUFTRAGGEBER), `die Begrüßung nennt den Auftraggeber: ${gesagt}`);
      for (const [sprache, hinweis] of Object.entries(KI_HINWEIS))
        assert.equal(hinweis.test(gesagt), sprache === begruessung, `KI-Hinweis nur auf ${begruessung}, geprüft ${sprache}: ${gesagt}`);
    });
});

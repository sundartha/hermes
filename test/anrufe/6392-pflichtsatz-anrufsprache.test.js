import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

async function anrufInit({ to, language }) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to,
        objective: "Termin vereinbaren (6392)",
        opening_sentence: satzAusAuftrag("Termin vereinbaren (6392)", language),
        ...(language === undefined ? {} : { language }),
      }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    return await initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
  } finally {
    await srv.stop();
  }
}

const KI_HINWEIS = { de: /KI-Assistent/, fr: /assistant IA/, en: /AI assistant/ };
const sagtPflichtsatz = (inhalt, sprache) => KI_HINWEIS[sprache].test(inhalt.dynamic_variables.eroeffnung_gesagt ?? "");

describe("6392: Pflichtsatz in der Anrufsprache, nie nach Landesnummer", () => {
  const OHNE_SPRACHE = [
    ["Frankreich", "+33612345678"],
    ["Japan", "+819012345678"],
    ["USA", "+15125550143"],
  ];
  for (const [land, to] of OHNE_SPRACHE) {
    it(`ohne language, Ziel ${land}: Gespraech und Pflichtsatz englisch`, async () => {
      const inhalt = await anrufInit({ to });
      assert.equal(inhalt.conversation_config_override.agent.language, "en", "ohne language spricht der Anruf Englisch");
      assert.ok(sagtPflichtsatz(inhalt, "en"), `ohne language kommt der englische Pflichtsatz: ${JSON.stringify(inhalt.dynamic_variables.eroeffnung_gesagt)}`);
      assert.ok(!sagtPflichtsatz(inhalt, "de"));
      assert.ok(!sagtPflichtsatz(inhalt, "fr"));
    });
  }

  it("language=fr, Ziel Deutschland: Gespraech und Pflichtsatz franzoesisch", async () => {
    const inhalt = await anrufInit({ to: "+4915123456789", language: "fr" });
    assert.equal(inhalt.conversation_config_override.agent.language, "fr");
    assert.ok(sagtPflichtsatz(inhalt, "fr"), JSON.stringify(inhalt.dynamic_variables.eroeffnung_gesagt));
  });

  it("language=ja ohne Textbaustein: Anbieter bekommt ja, Pflichtsatz englisch", async () => {
    const inhalt = await anrufInit({ to: "+4915123456789", language: "ja" });
    assert.equal(inhalt.conversation_config_override.agent.language, "ja");
    assert.ok(sagtPflichtsatz(inhalt, "en"), JSON.stringify(inhalt.dynamic_variables.eroeffnung_gesagt));
  });
});

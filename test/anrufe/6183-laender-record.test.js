import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { BASE_ENV, TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { PORTUGIESISCH, starteBegruessungsUebersetzer } from "../helpers/begruessung-uebersetzer.js";

process.env.WORLD_DEFAULT_LANGUAGE_ENABLED = BASE_ENV.WORLD_DEFAULT_LANGUAGE_ENABLED;
const { starteHermesAufPglite } = await import("../pg-helpers.js");
const { initInhaltAufPglite } = await import("./init-inhalt-pglite.js");

const HTTP_OK = 200;
const BRASILIEN = "+5511912345678";
const USA = "+15125550143";
const JAPAN = "+819012345678";
const DEUTSCHLAND = "+4915123456789";
const OBJECTIVE = "Termin vereinbaren (6183)";
const GRUND_PT = "Estou a ligar para marcar uma consulta.";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

async function mitServer(lauf, zusatzEnv = {}) {
  const modell = await starteBegruessungsUebersetzer();
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ANTHROPIC_BASE_URL: modell.url, ...zusatzEnv },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    await lauf(srv);
  } finally {
    await srv.stop();
    await modell.close();
  }
}

async function anrufInhalt(srv, to, language) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: language === "pt" ? GRUND_PT : satzAusAuftrag(OBJECTIVE, language), ...(language === undefined ? {} : { language }) }),
  });
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
}

const PT_BEGINN = `${PORTUGIESISCH.kopf} ${GRUND_PT.slice(0, -1)} – `;

function beginntPortugiesisch(inhalt, wo = "") {
  const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;
  assert.ok(gesagt.startsWith(PT_BEGINN), `${wo} die Begruessung kommt in der Anrufsprache pt: ${gesagt}`);
}

describe("Begruessung in der Anrufsprache, nie in der Sprache der Nummer, ueber POST /api/calls", () => {
  it("Startsprache pt und Ziel +55: Begruessung und Gespraech auf pt", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, BRASILIEN, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      beginntPortugiesisch(inhalt);
    });
  });

  it("ohne Startsprache und Ziel +55: Offenlegung und Gespraech auf Englisch", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, BRASILIEN);
      assert.equal(inhalt.conversation_config_override.agent.language, "en", "ohne Startsprache spricht der Anruf Englisch");
      const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
      assert.match(eroeffnung, /AI assistant/, `ohne Startsprache traegt die Eroeffnung die englische Offenlegung: ${eroeffnung}`);
      assert.ok(!eroeffnung.includes("KI-Assistent"), `ohne Startsprache keine deutsche Offenlegung: ${eroeffnung}`);
    });
  });

  it("Ziel +1 und +81 ohne Startsprache: Offenlegung auf Englisch", async () => {
    await mitServer(async (srv) => {
      for (const ziel of [USA, JAPAN]) {
        const inhalt = await anrufInhalt(srv, ziel);
        const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
        assert.match(eroeffnung, /AI assistant/, `${ziel}: ohne Startsprache traegt die Eroeffnung die englische Offenlegung: ${eroeffnung}`);
        assert.ok(!eroeffnung.includes("KI-Assistent"), `${ziel}: ohne Startsprache keine deutsche Offenlegung: ${eroeffnung}`);
      }
    });
  });

  it("Startsprache pt und Ziel +1 oder +81: Begruessung auf pt", async () => {
    await mitServer(async (srv) => {
      for (const ziel of [USA, JAPAN]) {
        const inhalt = await anrufInhalt(srv, ziel, "pt");
        beginntPortugiesisch(inhalt, ziel);
      }
    });
  });

  it("Ziel in DE mit Startsprache pt: Begruessung auf pt, nie die Sprache der Nummer", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, DEUTSCHLAND, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      beginntPortugiesisch(inhalt);
    });
  });

  it("Startsprache pt, Ziel +55 und Weltstandard de: Begruessung bleibt pt", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, BRASILIEN, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      beginntPortugiesisch(inhalt);
    }, { WORLD_DEFAULT_LANGUAGE_ENABLED: "false" });
  });
});

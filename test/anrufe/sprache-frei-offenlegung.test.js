import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const ES_NUMMER = "+34612345678";
const FR_NUMMER = "+33612345678";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

async function eroeffnungFuer({ to, language, env = {} }) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ...env },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to,
        objective: "Termin vereinbaren",
        opening_sentence:
          language === "de" ? "Es geht um Folgendes: Termin vereinbaren." : "Here's what I'm calling about: Termin vereinbaren.",
        language,
      }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    const inhalt = await initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
    return inhalt.dynamic_variables.eroeffnung_gesagt;
  } finally {
    await srv.stop();
  }
}

function englischerDrittSatz(eroeffnung) {
  assert.ok(eroeffnung.startsWith("Hello, this is Hermes. "), JSON.stringify(eroeffnung));
  assert.match(eroeffnung, / – I am the AI assistant of /, JSON.stringify(eroeffnung));
  assert.ok(!eroeffnung.includes("KI-Assistent"), JSON.stringify(eroeffnung));
}

describe("Begruessung bei Startsprache ohne vorbefuellte Texte und ohne erreichbare Uebersetzung", () => {
  it("SO-1: Startsprache es, DE-Nummer, ohne erreichbare Uebersetzung -> englischer Dritt-Satz, nicht die Sprache der Nummer", async () => {
    const eroeffnung = await eroeffnungFuer({ to: TELNYX_TEST_PEER_NUMBER, language: "es" });
    englischerDrittSatz(eroeffnung);
  });

  it("SO-2: Startsprache es, Land ohne Eintrag (ES), ohne erreichbare Uebersetzung -> englischer Dritt-Satz", async () => {
    const eroeffnung = await eroeffnungFuer({ to: ES_NUMMER, language: "es" });
    englischerDrittSatz(eroeffnung);
  });

  it("SO-3: Startsprache es, FR-Nummer, ohne erreichbare Uebersetzung -> englischer Dritt-Satz, nicht franzoesisch", async () => {
    const eroeffnung = await eroeffnungFuer({ to: FR_NUMMER, language: "es" });
    englischerDrittSatz(eroeffnung);
    assert.ok(!eroeffnung.includes("assistant IA"), JSON.stringify(eroeffnung));
  });

  it("SO-4: Startsprache de, Land ohne Eintrag (ES) -> Offenlegung bleibt beim Auftraggeber deutsch", async () => {
    const eroeffnung = await eroeffnungFuer({ to: ES_NUMMER, language: "de" });
    assert.ok(eroeffnung.includes("KI-Assistent"), JSON.stringify(eroeffnung));
    assert.ok(!eroeffnung.includes("the AI assistant of"), JSON.stringify(eroeffnung));
  });
});

describe("Offenlegung mit Render-Standard WORLD_DEFAULT_LANGUAGE_ENABLED=false", () => {
  it("SO-6: Startsprache es, Land ohne Eintrag (ES), ohne erreichbare Uebersetzung -> englischer Dritt-Satz, nicht deutsch", async () => {
    const eroeffnung = await eroeffnungFuer({
      to: ES_NUMMER,
      language: "es",
      env: { WORLD_DEFAULT_LANGUAGE_ENABLED: "false" },
    });
    englischerDrittSatz(eroeffnung);
  });
});

describe("Offenlegung ohne Startsprache", () => {
  it("SO-5: ohne Startsprache, Land ohne Eintrag (ES) -> Offenlegung englisch, nicht deutsch", async () => {
    const eroeffnung = await eroeffnungFuer({ to: ES_NUMMER });
    assert.match(eroeffnung, /AI assistant/, `ohne Startsprache traegt die Eroeffnung die englische Offenlegung: ${JSON.stringify(eroeffnung)}`);
    assert.ok(!eroeffnung.includes("KI-Assistent"), JSON.stringify(eroeffnung));
  });

  it("SO-7: ohne Startsprache bei Render-Standard WORLD_DEFAULT_LANGUAGE_ENABLED=false -> Offenlegung englisch", async () => {
    const eroeffnung = await eroeffnungFuer({ to: ES_NUMMER, env: { WORLD_DEFAULT_LANGUAGE_ENABLED: "false" } });
    assert.match(eroeffnung, /AI assistant/, `der Schalter aendert den Rueckfall Englisch nicht: ${JSON.stringify(eroeffnung)}`);
    assert.ok(!eroeffnung.includes("KI-Assistent"), JSON.stringify(eroeffnung));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LANGUAGE_FOR_COUNTRY, SUPPORTED_LANGUAGES, disclosurePrefixFor, languageForCountry } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { BASE_ENV, TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

process.env.WORLD_DEFAULT_LANGUAGE_ENABLED = BASE_ENV.WORLD_DEFAULT_LANGUAGE_ENABLED;
const { starteHermesAufPglite } = await import("../pg-helpers.js");
const { initInhaltAufPglite } = await import("./init-inhalt-pglite.js");

const HTTP_OK = 200;
const ISO_ANZAHL = 249;
const EIGENE_SPRACHE = new Map([["DE", "de"], ["AT", "de"], ["CH", "de"], ["FR", "fr"], ["GB", "en"], ["IE", "en"]]);
const BEKANNTE_LAENDER = ["AD", "BR", "DE", "ES", "FR", "GB", "JP", "NZ", "PT", "US", "ZA", "ZW"];
const BRASILIEN = "+5511912345678";
const USA = "+15125550143";
const JAPAN = "+819012345678";
const DEUTSCHLAND = "+4915123456789";
const OBJECTIVE = "Termin vereinbaren (6183)";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

async function mitServer(lauf, zusatzEnv = {}) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ...zusatzEnv },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function anrufInhalt(srv, to, language) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, language), ...(language === undefined ? {} : { language }) }),
  });
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
}

describe("LANGUAGE_FOR_COUNTRY: ein Eintrag je ISO-3166-Alpha-2-Land", () => {
  it("hat alle 249 Laender, jeder Wert ist eine unterstuetzte Sprache", () => {
    const eintraege = Object.entries(LANGUAGE_FOR_COUNTRY);
    assert.equal(eintraege.length, ISO_ANZAHL);
    for (const [land, sprache] of eintraege) {
      assert.match(land, /^[A-Z]{2}$/, land);
      assert.ok(SUPPORTED_LANGUAGES.includes(sprache), `${land}: ${sprache}`);
    }
  });

  it("kennt bekannte Laender, die sechs Ausnahmen haben ihre Sprache, alle anderen en", () => {
    const tabelle = new Map(Object.entries(LANGUAGE_FOR_COUNTRY));
    for (const land of BEKANNTE_LAENDER) assert.ok(tabelle.has(land), land);
    for (const [land, sprache] of tabelle) assert.equal(sprache, EIGENE_SPRACHE.get(land) ?? "en", land);
  });

  it("languageForCountry bleibt fuer Laender ohne eigenes Bundle beim Weltstandard", () => {
    assert.equal(languageForCountry("BR"), "en");
    assert.equal(languageForCountry("fr"), "fr");
    assert.equal(languageForCountry(undefined), "en");
    assert.equal(languageForCountry(null), "en");
    assert.equal(languageForCountry("de"), "de");
    assert.equal(languageForCountry(" "), "en");
  });
});

describe("Offenlegung en fuer Ziele ohne eigenen Text, ueber POST /api/calls", () => {
  it("Startsprache pt und Ziel +55: Offenlegung en, Gespraech auf pt", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, BRASILIEN, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      assert.ok(inhalt.dynamic_variables.eroeffnung_gesagt.startsWith(disclosurePrefixFor("en")));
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

  it("Startsprache pt und Ziel +1 oder +81: Offenlegung en", async () => {
    await mitServer(async (srv) => {
      for (const ziel of [USA, JAPAN]) {
        const inhalt = await anrufInhalt(srv, ziel, "pt");
        assert.ok(inhalt.dynamic_variables.eroeffnung_gesagt.startsWith(disclosurePrefixFor("en")), ziel);
      }
    });
  });

  it("Ziel in DE mit Startsprache pt: Offenlegung en, nie die Sprache der Nummer", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, DEUTSCHLAND, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      assert.ok(inhalt.dynamic_variables.eroeffnung_gesagt.startsWith(disclosurePrefixFor("en")));
    });
  });

  it("Startsprache pt, Ziel +55 und Weltstandard de: Offenlegung bleibt en", async () => {
    await mitServer(async (srv) => {
      const inhalt = await anrufInhalt(srv, BRASILIEN, "pt");
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");
      assert.ok(inhalt.dynamic_variables.eroeffnung_gesagt.startsWith(disclosurePrefixFor("en")));
    }, { WORLD_DEFAULT_LANGUAGE_ENABLED: "false" });
  });
});

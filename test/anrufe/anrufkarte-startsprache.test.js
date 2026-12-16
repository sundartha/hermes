import assert from "node:assert/strict";
import { test } from "node:test";

import { planProfileFor } from "../../src/plans.ts";
import { mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const TENANT = "t_anrufkarte";
const SUB = "sub-anrufkarte";
const SENDER = "+4915110000093";
const PEER = "+4915112340093";
const WIDGET_SPRACHE = "hermes/locale";
const INHALTSSPRACHE = "hermes/content_locale";
const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const MANDANTENSPRACHE = "it";

async function speichereMandantensprache(srv) {
  const einstellungen = await srv.sql("UPDATE settings SET language = $1 WHERE tenant_id = $2 RETURNING tenant_id", [MANDANTENSPRACHE, TENANT]);
  const nummern = await srv.sql("UPDATE number SET language = $1 WHERE id = $2 RETURNING id", [MANDANTENSPRACHE, `num_${TENANT}`]);
  assert.equal(einstellungen.rows.length + nummern.rows.length, 2, "Mandantensprache steht in Einstellungen und Nummer");
}

function seed() {
  const bestand = seedState({
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: planProfileFor("business") },
    numbers: [
      {
        id: `num_${TENANT}`,
        e164: SENDER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_h2t1_1",
      },
    ],
  });
  return { ...bestand, settings: { [TENANT]: {} } };
}

async function mitAnrufkarte(lauf) {
  const idp = await startIdp();
  let srv = null;
  try {
    srv = await starteHermesAufPglite({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        MCP_UI_ENABLED: "true",
        ...VORSPANN_ENV,
        ...vorspannMandantenUmgebung([TENANT]),
      },
      seed: seed(),
    });
    await speichereMandantensprache(srv);
    const platziere = async (eingabeZusatz) => {
      const body = toolCall("place_call", {
        to: PEER,
        objective: "Termin vereinbaren",
        opening_sentence: satzAusAuftrag("Termin vereinbaren", eingabeZusatz.language),
        ...eingabeZusatz,
      });
      return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), body));
    };
    return await lauf({ srv, platziere });
  } finally {
    await srv?.stop();
    await idp.close();
  }
}

test("AK-1: place_call mit language=fr traegt die Widget-Sprache fr, eine eigene Inhaltssprache gibt es nicht mehr", async () => {
  await mitAnrufkarte(async ({ platziere }) => {
    const result = await platziere({ language: "fr" });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(result._meta[WIDGET_SPRACHE], "fr");
    assert.equal(INHALTSSPRACHE in result._meta, false, "hermes/content_locale entfaellt");
  });
});

test("AK-2: place_call ohne language wird abgelehnt und legt keinen Anruf an, auch bei gespeicherter Mandantensprache", async () => {
  await mitAnrufkarte(async ({ srv, platziere }) => {
    const result = await platziere({});
    assert.equal(result.isError, true, `place_call ohne language muss abgelehnt werden: ${JSON.stringify(result)}`);
    assert.equal((await srv.leseSpeicher()).calls.length, 0, "kein Anruf angelegt");
  });
});

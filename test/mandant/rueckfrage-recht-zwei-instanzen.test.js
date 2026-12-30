import assert from "node:assert/strict";
import { test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { initInhaltFuer, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT = "t_rueckfrage_zwei";
const SUB = "sub-rueckfrage-zwei";
const SENDER = "+4915110000094";
const ZIEL = "+4915112340094";
const AUFTRAG = "Termin vereinbaren";
const RUECKFRAGE = "consult_available";
const OFFEN = "available";
const ZU = "unavailable";

function seed() {
  const bestand = seedState({
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde Beispiel", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: planProfileFor("business") },
    numbers: [
      {
        id: `num_${TENANT}`,
        e164: SENDER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_rueckfrage_zwei",
      },
    ],
  });
  return { ...bestand, settings: { [TENANT]: {} } };
}

async function mitInstanzB(lauf) {
  const idp = await startIdp();
  let srv = null;
  try {
    srv = await starteHermesAufTestdatenbank({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        MCP_UI_ENABLED: "true",
        ELEVENLABS_OUTBOUND_ENABLED: "true",
        ELEVENLABS_RESULT_POLL_MS: "60000",
        CONSULT_ENABLED: "true",
        ASSISTANT_CONTEXT_ENABLED: "true",
        ...vorspannMandantenUmgebung([TENANT]),
      },
      seed: seed(),
    });
    await srv.leseSpeicher();
    return await lauf({ srv, token: () => idp.sign({ sub: SUB }) });
  } finally {
    await srv?.stop();
    await idp.close();
  }
}

const rueckfrageAufA = (srv, erlaubt) =>
  srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [TENANT, JSON.stringify({ allowConsult: erlaubt })]);

async function rueckfrageImGespraech({ srv, token }) {
  const body = toolCall("place_call", { to: ZIEL, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: "de" });
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await token(), body));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  const inhalt = await initInhaltFuer(srv, { callId: ergebnis.structuredContent.call_id });
  return inhalt.dynamic_variables[RUECKFRAGE];
}

test("schaltet A die Rueckfrage beim Kunden ab, bietet der Agent eines place_call auf B sie nicht mehr an", async () => {
  await mitInstanzB(async (b) => {
    assert.equal(await rueckfrageImGespraech(b), OFFEN, "Ausgangslage: mit dem Recht bietet der Agent die Rueckfrage an");

    await rueckfrageAufA(b.srv, false);

    assert.equal(await rueckfrageImGespraech(b), ZU, "B hat das abgeschaltete Recht aus seiner alten Kopie an den Gespraechsagenten gegeben");
  });
});

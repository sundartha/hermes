import assert from "node:assert/strict";
import { test } from "node:test";

import { mcpPost, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const TENANT = "t_zustandssprache";
const SUB = "sub-zustandssprache";
const ANRUF_ID = "call_zustandssprache";
const AGENT_SATZ = "Eins";
const GEGEN_SATZ = "Zwei";
const MANDANTENSPRACHE_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data, language)
  SELECT $1, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data, $2 FROM settings WHERE tenant_id = 'owner'
  ON CONFLICT (tenant_id) DO UPDATE SET language = EXCLUDED.language`;

function seed(startsprache) {
  return seedState({
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde", kycLevel: "card" }],
    numbers: [
      {
        id: `num_${TENANT}`,
        e164: "+4915110000094",
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    calls: [
      seedCall({
        id: ANRUF_ID,
        tenantId: TENANT,
        language: startsprache,
        transcript: [
          { role: "agent", text: AGENT_SATZ },
          { role: "callee", text: GEGEN_SATZ },
        ],
      }),
    ],
  });
}

async function zeilenDerSeite(startsprache, mandantensprache) {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" },
    seed: seed(startsprache),
  }).catch(async (fehler) => {
    await idp.close();
    throw fehler;
  });
  try {
    await srv.sql("UPDATE number SET language = $1 WHERE id = $2", [mandantensprache, `num_${TENANT}`]);
    await srv.sql(MANDANTENSPRACHE_SQL, [TENANT, mandantensprache]);
    const body = toolCall("get_call_status", { call_id: ANRUF_ID, language: startsprache });
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), body));
    assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
    return antwort.structuredContent.last_transcript_lines;
  } finally {
    await srv.stop();
    await idp.close();
  }
}

const ERWARTETE_ZEILEN = Object.freeze([
  { role: "agent", text: AGENT_SATZ },
  { role: "counterparty", text: GEGEN_SATZ },
]);

async function beideSeitenGleich(startsprache, { staging, live }) {
  assert.deepEqual(await zeilenDerSeite(startsprache, staging), ERWARTETE_ZEILEN, `Staging, Mandantensprache ${staging}: Rolle als Kennwort, Text ohne Vorsatz`);
  assert.deepEqual(await zeilenDerSeite(startsprache, live), ERWARTETE_ZEILEN, `Live, Mandantensprache ${live}: Rolle als Kennwort, Text ohne Vorsatz`);
}

test("Zustandsabfrage zu einem franzoesisch gestarteten Anruf liefert auf beiden Seiten die Rollen als Kennwort, unabhaengig von der Mandantensprache", async () => {
  await beideSeitenGleich("fr", { staging: "de", live: "en" });
});

test("Zustandsabfrage zu einem deutsch gestarteten Anruf liefert auf beiden Seiten die Rollen als Kennwort, unabhaengig von der Mandantensprache", async () => {
  await beideSeitenGleich("de", { staging: "en", live: "fr" });
});

test("Zustandsabfrage zu einem englisch gestarteten Anruf liefert auf beiden Seiten die Rollen als Kennwort, unabhaengig von der Mandantensprache", async () => {
  await beideSeitenGleich("en", { staging: "de", live: "fr" });
});

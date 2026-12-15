import assert from "node:assert/strict";
import { test } from "node:test";

import { localeFor } from "../../src/i18n/locales.ts";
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

async function beideSeitenAntwortenIn(startsprache, { staging, live }) {
  const texte = localeFor(startsprache).anrufAnsicht;
  assert.ok(texte, `localeFor("${startsprache}").anrufAnsicht traegt die Sprecherrollen in der Anrufsprache`);
  const erwartet = [`${texte.roleAgent}: ${AGENT_SATZ}`, `${texte.roleCounterparty}: ${GEGEN_SATZ}`];
  assert.deepEqual(await zeilenDerSeite(startsprache, staging), erwartet, `Staging, Mandantensprache ${staging}`);
  assert.deepEqual(await zeilenDerSeite(startsprache, live), erwartet, `Live, Mandantensprache ${live}`);
}

test("Zustandsabfrage zu einem franzoesisch gestarteten Anruf antwortet auf beiden Seiten franzoesisch, nicht in der Mandantensprache", async () => {
  await beideSeitenAntwortenIn("fr", { staging: "de", live: "en" });
});

test("Zustandsabfrage zu einem deutsch gestarteten Anruf antwortet auf beiden Seiten deutsch, nicht in der Mandantensprache", async () => {
  await beideSeitenAntwortenIn("de", { staging: "en", live: "fr" });
});

test("Zustandsabfrage zu einem englisch gestarteten Anruf antwortet auf beiden Seiten englisch, nicht in der Mandantensprache", async () => {
  await beideSeitenAntwortenIn("en", { staging: "de", live: "fr" });
});

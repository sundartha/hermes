import assert from "node:assert/strict";
import { test } from "node:test";

import { localeFor } from "../../src/i18n/locales.ts";
import { mcpPost, readToolResult, seedCall, seedState, startIdp, startServer, toolCall } from "../helpers.js";

const TENANT = "t_zustandssprache";
const SUB = "sub-zustandssprache";
const ANRUF_ID = "call_zustandssprache";
const AGENT_SATZ = "Eins";
const GEGEN_SATZ = "Zwei";

function seed(startsprache, mandantensprache) {
  return seedState({
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde", kycLevel: "card" }],
    settings: { [TENANT]: { language: mandantensprache } },
    numbers: [
      {
        id: `num_${TENANT}`,
        e164: "+4915110000094",
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        language: mandantensprache,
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
  const srv = await startServer({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" },
    seed: seed(startsprache, mandantensprache),
  });
  try {
    const body = toolCall("get_call_status", { call_id: ANRUF_ID });
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), body));
    assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
    return antwort.structuredContent.last_transcript_lines;
  } finally {
    await srv.stop();
    await idp.close();
  }
}

async function beideSeitenAntwortenIn(startsprache, { staging, live }) {
  const texte = localeFor(startsprache).mcp;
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

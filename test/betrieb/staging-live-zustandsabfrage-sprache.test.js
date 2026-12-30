import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT = "t_zustandssprache";
const SUB = "sub-zustandssprache";
const ZEITGRENZE_MS = 120_000;

const FAELLE = [
  { name: "franzoesisch", sprache: "fr", agent: "Bonjour, je vous appelle pour un rendez-vous.", gegenseite: "Oui, jeudi me convient." },
  { name: "deutsch", sprache: "de", agent: "Guten Tag, es geht um einen Termin.", gegenseite: "Ja, Donnerstag passt." },
  { name: "englisch", sprache: "en", agent: "Hello, I am calling about an appointment.", gegenseite: "Yes, Thursday works." },
];
const anrufId = (sprache) => `call_zustandssprache_${sprache}`;

const saat = () =>
  seedState({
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
    calls: FAELLE.map(({ sprache, agent, gegenseite }) =>
      seedCall({
        id: anrufId(sprache),
        tenantId: TENANT,
        language: sprache,
        transcript: [
          { role: "agent", text: agent },
          { role: "callee", text: gegenseite },
        ],
      }),
    ),
  });

let idp;
let hermes;
before(
  async () => {
    idp = await startIdp();
    hermes = await starteHermesAufTestdatenbank({
      env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" },
      seed: saat(),
    });
  },
  { timeout: ZEITGRENZE_MS },
);
after(async () => {
  await hermes?.stop();
  await idp?.close();
});

for (const { name, sprache, agent, gegenseite } of FAELLE) {
  test(`Zustandsabfrage zu einem ${name} gestarteten Anruf liefert das Gesagte mit den Rollen als Kennwort`, async () => {
    const abfrage = toolCall("get_call_status", { call_id: anrufId(sprache), language: sprache });
    const antwort = await readToolResult(await mcpPost(`${hermes.localUrl}/mcp`, await idp.sign({ sub: SUB }), abfrage));
    assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
    assert.deepEqual(antwort.structuredContent.last_transcript_lines, [
      { role: "agent", text: agent },
      { role: "counterparty", text: gegenseite },
    ]);
  });
}

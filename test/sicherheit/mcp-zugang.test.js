import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { mcpPost, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT_A = "t_sg_a";
const TENANT_B = "t_sg_b";
const SUB_A = "sub-sg-a";
const SUB_B = "sub-sg-b";
const CALL_A = "call_sg_a";
const CALL_B = "call_sg_b";
const SUMMARY_A = "Termin beim Zahnarzt bestaetigt";
const SUMMARY_B = "Vertrauliche Absprache mit Kanzlei Fremd";

const customer = (id, idpSubject) => ({
  id,
  idpSubject,
  status: "active",
  ownerName: `${id} Kunde`,
  kycLevel: KYC_LEVEL.CARD,
  ...kontingentSaat(),
});

const hermes = {};

before(async () => {
  hermes.idp = await startIdp();
  hermes.srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: hermes.idp.issuer,
      MULTI_TENANT: "true",
      MCP_UI_ENABLED: "true",
    },
    seed: seedState({
      tenants: [customer(TENANT_A, SUB_A), customer(TENANT_B, SUB_B)],
      profiles: { [TENANT_A]: planProfileFor("business"), [TENANT_B]: planProfileFor("business") },
      calls: [
        seedCall({ id: CALL_A, tenantId: TENANT_A, status: "completed", summary: SUMMARY_A, result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin bestaetigt" }, nextSteps: [] } }),
        seedCall({ id: CALL_B, tenantId: TENANT_B, status: "completed", summary: SUMMARY_B, result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin bestaetigt" }, nextSteps: [] } }),
      ],
    }),
  });
});

after(async () => {
  await hermes.srv?.stop();
  await hermes.idp?.close();
});

const toMcp = (token, body) => mcpPost(`${hermes.srv.localUrl}/mcp`, token, body);
const useTool = async (token, name, args) => readToolResult(await toMcp(token, toolCall(name, args)));

test("SG-02 Anruf eines anderen Mandanten ist per Kennung nicht abrufbar", async () => {
  const tokenA = await hermes.idp.sign({ sub: SUB_A });

  const foreign = await useTool(tokenA, "get_call_result", { call_id: CALL_B, language: "en" });
  const own = await useTool(tokenA, "get_call_result", { call_id: CALL_A, language: "en" });

  assert.equal(foreign.isError, true);
  assert.equal(JSON.stringify(foreign).includes(SUMMARY_B), false);
  assert.notEqual(own.isError, true);
  assert.equal(JSON.stringify(own).includes(SUMMARY_A), true);
});

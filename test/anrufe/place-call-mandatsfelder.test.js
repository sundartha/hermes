import assert from "node:assert/strict";
import { test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { mcpPost, readRpcMessage, seedState, startIdp, toolCall } from "../helpers.js";
import { MCP_WIRE_PATHS_PGLITE } from "../mcp-draht-pfade.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const MANDANT = "t_mandatsfelder";
const SUBJECT = "sub-mandatsfelder";
const ABSENDER = "+4915110000091";
const ZIEL = "+4915112340097";
const PERIODE_SEIT_S = 86_400;
const MS_JE_SEKUNDE = 1000;
const ABO_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const SPIELRAUM = "bis 60 Euro";
const AUSSERHALB_DES_RAHMENS =
  "Outside this frame the agent commits to nothing and takes a message; WITHOUT this field that applies to every proposal.";
const SENSIBLE_THEMEN =
  "For contracts, loans, insurance, tenancy, employment or legal matters, let decide_freely cover appointment times only, so the agent agrees to no terms there.";

for (const { label, snapshot } of MCP_WIRE_PATHS_PGLITE) {
  test(`place_call (${label}) bietet im Mandat nur an, was am Telefon wirkt, und sagt, was außerhalb des Rahmens geschieht`, async () => {
    const { tools } = await snapshot();
    const placeCall = tools.find((tool) => tool.name === "place_call");
    assert.ok(placeCall, "place_call fehlt in tools/list");
    const { mandate } = placeCall.inputSchema.properties;
    const felder = mandate.properties;
    assert.deepEqual(Object.keys(felder).toSorted(), ["decide_freely", "fallback_order"]);
    assert.ok(felder.decide_freely.description.includes(AUSSERHALB_DES_RAHMENS), felder.decide_freely.description);
    assert.ok(placeCall.description.includes(SENSIBLE_THEMEN), placeCall.description);
    assert.doesNotMatch(JSON.stringify(tools), /on_out_of_scope|accept_best/);
  });
}

function mandantMitAboUndNummer() {
  return seedState({
    tenants: [
      {
        id: MANDANT,
        idpSubject: SUBJECT,
        status: "active",
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: "business",
        stripeCurrentPeriodStart: Math.floor(Date.parse(isoVor(PERIODE_SEIT_S)) / MS_JE_SEKUNDE),
      },
    ],
    profiles: { [MANDANT]: planProfileFor("business") },
    numbers: [vorspannSeedNummer({ tenantId: MANDANT, nummer: ABSENDER })],
  });
}

async function rufeUeberMcpAn(mandate) {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...vorspannMandantenUmgebung([MANDANT]),
      ALLOWED_COUNTRY_CODES: "+49",
      MINUTEN_PRO: "120",
    },
    seed: mandantMitAboUndNummer(),
  });
  try {
    await srv.sql(ABO_AKTIV_SQL, [MANDANT]);
    const token = await idp.sign({ sub: SUBJECT });
    const auftrag = {
      to: ZIEL,
      objective: "Termin vereinbaren",
      opening_sentence: "Ich rufe an, um einen Termin zu vereinbaren.",
      language: "de",
      mandate,
    };
    const antwort = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftrag)));
    return { antwort, anrufe: (await srv.leseSpeicher()).calls, gewaehlt: srv.vorspannAttrappe.pfade.filter((pfad) => pfad === "/v2/calls") };
  } finally {
    await srv.stop();
    await idp.close();
  }
}

for (const [fall, mandate, gespeichert] of [
  ["neben einem Spielraum", { decide_freely: SPIELRAUM, on_out_of_scope: "accept_best" }, { decide_freely: SPIELRAUM }],
  ["mit einem nie angebotenen Wert", { decide_freely: SPIELRAUM, on_out_of_scope: "nope" }, { decide_freely: SPIELRAUM }],
  ["als einziges Mandatsfeld", { on_out_of_scope: "accept_best" }, null],
]) {
  test(`ein Assistent mit altem Schema schickt on_out_of_scope ${fall}: der Anruf kommt trotzdem zustande`, async () => {
    const { antwort, anrufe, gewaehlt } = await rufeUeberMcpAn(mandate);
    assert.ok(antwort.result && !antwort.result.isError, `place_call wurde abgelehnt: ${JSON.stringify(antwort)}`);
    const { call_id: callId, status } = antwort.result.structuredContent;
    assert.equal(status, "dialing");
    assert.equal(anrufe.length, 1, "genau ein Anruf");
    assert.equal(gewaehlt.length, 1, "beim Telefonanbieter wird genau einmal gewählt");
    assert.equal(anrufe[0].id, callId);
    assert.equal(anrufe[0].direction, "outbound");
    assert.deepEqual(anrufe[0].mandate, gespeichert, "das alte Feld wird nicht am Anruf gespeichert");
  });
}

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { mcpPost, readRpcMessage, seedState, startIdp, toolCall } from "../helpers.js";
import { CONSULT_ON, httpToolsList, legacySnapshotTestdatenbank, NO_TENANT_SUBJECT, OAUTH_SUBJECT, oauthSnapshotTestdatenbank, stdioSnapshot } from "../mcp-draht-pfade.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZIEL = "+4915112340097";
const SPIELRAUM = "bis 60 Euro";
const AUSSERHALB_DES_RAHMENS =
  "Outside this frame the agent commits to nothing and takes a message; WITHOUT this field that applies to every proposal.";
const SENSIBLE_THEMEN =
  "In calls about contracts, loans, insurance, tenancy, employment or legal matters it is meant to cover appointment times only.";

const ALTES_FELD = [
  ["neben einem Spielraum", { decide_freely: SPIELRAUM, on_out_of_scope: "accept_best" }, { decide_freely: SPIELRAUM }],
  ["mit einem nie angebotenen Wert", { decide_freely: SPIELRAUM, on_out_of_scope: "nope" }, { decide_freely: SPIELRAUM }],
  ["als einziges Mandatsfeld", { on_out_of_scope: "accept_best" }, null],
];

const mandanten = vorspannMandanten({ kennung: "mandatsfelder", anzahl: ALTES_FELD.length + 1, angaben: { ownerName: "Kunde" } });
const subjectVon = (kunde) => `sub-${kunde.id}`;

let idp;
let srv;

before(async () => {
  idp = await startIdp();
  const { tenants, ...saat } = mandanten.saat;
  srv = await starteHermesAufTestdatenbank({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true", ...mandanten.env },
    seed: seedState({ ...saat, tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant) })) }),
  });
});

after(async () => {
  await srv?.stop();
  await idp?.close();
});

const mcpUrl = () => `${srv.localUrl}/mcp`;
const angemeldeteWerkzeuge = async (sub) => httpToolsList(mcpUrl(), await idp.sign({ sub }));
const werkzeugeAus = async (snapshot) => (await snapshot).tools;

const WEGE = [
  ["HTTP ohne Anmeldung, ohne Consult", () => werkzeugeAus(legacySnapshotTestdatenbank({}))],
  ["HTTP ohne Anmeldung, mit Consult", () => werkzeugeAus(legacySnapshotTestdatenbank(CONSULT_ON))],
  ["HTTP OAuth, ohne Consult", () => angemeldeteWerkzeuge(subjectVon(mandanten.naechster()))],
  ["HTTP OAuth, mit Consult", () => werkzeugeAus(oauthSnapshotTestdatenbank({ subject: OAUTH_SUBJECT, env: CONSULT_ON }))],
  ["HTTP OAuth, ohne Mandant", () => angemeldeteWerkzeuge(NO_TENANT_SUBJECT)],
  ["stdio, ohne Consult", () => werkzeugeAus(stdioSnapshot({}))],
  ["stdio, mit Consult", () => werkzeugeAus(stdioSnapshot(CONSULT_ON))],
];

const hinweiseIn = (text) => text.split(SENSIBLE_THEMEN).length - 1;

for (const [weg, leseWerkzeuge] of WEGE) {
  test(`place_call (${weg}) bietet im Mandat nur an, was am Telefon wirkt, sagt, was außerhalb des Rahmens geschieht, und nennt als einziges Werkzeug genau einmal, dass es bei sensiblen Themen nur um Termine geht`, async () => {
    const tools = await leseWerkzeuge();
    const placeCall = tools.find((tool) => tool.name === "place_call");
    assert.ok(placeCall, "place_call fehlt in tools/list");
    const { mandate } = placeCall.inputSchema.properties;
    const felder = mandate.properties;
    assert.deepEqual(Object.keys(felder).toSorted(), ["decide_freely", "fallback_order"]);
    assert.ok(felder.decide_freely.description.includes(AUSSERHALB_DES_RAHMENS), felder.decide_freely.description);
    assert.equal(hinweiseIn(felder.decide_freely.description), 1, felder.decide_freely.description);
    assert.equal(hinweiseIn(JSON.stringify(placeCall)), 1, "der Hinweis steht in place_call nur an einer Stelle");
    const mitHinweis = tools.filter((tool) => hinweiseIn(JSON.stringify(tool)) > 0);
    assert.deepEqual(mitHinweis.map((tool) => tool.name), ["place_call"]);
    assert.doesNotMatch(JSON.stringify(tools), /on_out_of_scope|accept_best/);
  });
}

async function rufeUeberMcpAn(kunde, mandate) {
  const auftrag = {
    to: ZIEL,
    objective: "Termin vereinbaren",
    opening_sentence: "Ich rufe an, um einen Termin zu vereinbaren.",
    language: "de",
    mandate,
  };
  const token = await idp.sign({ sub: subjectVon(kunde) });
  return readRpcMessage(await mcpPost(mcpUrl(), token, toolCall("place_call", auftrag)));
}

for (const [fall, mandate, gespeichert] of ALTES_FELD) {
  test(`ein Assistent mit altem Schema schickt on_out_of_scope ${fall}: der Anruf kommt trotzdem zustande`, async () => {
    const kunde = mandanten.naechster();
    const antwort = await rufeUeberMcpAn(kunde, mandate);
    assert.ok(antwort.result && !antwort.result.isError, `place_call wurde abgelehnt: ${JSON.stringify(antwort)}`);
    const { call_id: callId, status } = antwort.result.structuredContent;
    assert.equal(status, "dialing");
    const anrufe = (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);
    assert.equal(anrufe.length, 1, "genau ein Anruf");
    const wahlen = srv.vorspannAttrappe.waehlaufrufe.filter(({ from }) => from === kunde.e164);
    assert.equal(wahlen.length, 1, "beim Telefonanbieter wird genau einmal gewählt");
    assert.equal(anrufe[0].id, callId);
    assert.equal(anrufe[0].direction, "outbound");
    assert.deepEqual(anrufe[0].mandate, gespeichert, "das alte Feld wird nicht am Anruf gespeichert");
  });
}

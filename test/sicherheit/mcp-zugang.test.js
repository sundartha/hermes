import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_OUTBOUND_BOOT_ENV, mcpPost, readRpcMessage, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 20_000 };

const TENANT_A = "t_sg_a";
const TENANT_B = "t_sg_b";
const TENANT_OHNE_LAUFENDE_ANRUFE = "t_sg_c";
const SUB_A = "sub-sg-a";
const SUB_B = "sub-sg-b";
const SUB_OHNE_LAUFENDE_ANRUFE = "sub-sg-c";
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
      ...EL_OUTBOUND_BOOT_ENV,
      ...vorspannMandantenUmgebung([TENANT_A, TENANT_OHNE_LAUFENDE_ANRUFE]),
    },
    seed: seedState({
      tenants: [customer(TENANT_A, SUB_A), customer(TENANT_B, SUB_B), customer(TENANT_OHNE_LAUFENDE_ANRUFE, SUB_OHNE_LAUFENDE_ANRUFE)],
      profiles: { [TENANT_A]: planProfileFor("business"), [TENANT_B]: planProfileFor("business"), [TENANT_OHNE_LAUFENDE_ANRUFE]: planProfileFor("business") },
      calls: [
        seedCall({ id: CALL_A, tenantId: TENANT_A, status: "completed", summary: SUMMARY_A, result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin bestaetigt" }, nextSteps: [] } }),
        seedCall({ id: CALL_B, tenantId: TENANT_B, status: "completed", summary: SUMMARY_B, result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin bestaetigt" }, nextSteps: [] } }),
      ],
      numbers: [
        {
          id: "num_sg_a",
          e164: "+4915110000098",
          tenantId: TENANT_A,
          provider: "telnyx",
          status: "active",
          providerNumberId: null,
          providerAgentPhoneNumberId: "phnum_sg_a",
        },
        vorspannSeedNummer({ tenantId: TENANT_OHNE_LAUFENDE_ANRUFE, nummer: "+4915110000097" }),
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

for (const [fall, angaben, ziel, auftraggeber] of [
  ["mit E-Mail im Token steht die E-Mail", { sub: SUB_A, email: "kundin@team.test" }, "+4915112340201", "kundin@team.test"],
  ["mit leerer E-Mail im Token steht die Kennung der Anmeldung", { sub: SUB_A, email: "" }, "+4915112340202", "sub-sg-a"],
]) {
  test(`Startet eine Kundin über ihren Assistenten einen Anruf, ${fall} als Auftraggeber am Anruf`, async () => {
    const ergebnis = await useTool(await hermes.idp.sign(angaben), "place_call", {
      to: ziel,
      objective: "Termin",
      opening_sentence: "Es geht um Folgendes: Termin.",
      language: "de",
    });

    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    const { calls } = await hermes.srv.leseSpeicher();
    const anruf = calls.find(({ id }) => id === ergebnis.structuredContent.call_id);
    assert.deepEqual({ tenantId: anruf.tenantId, requestedBy: anruf.requestedBy }, { tenantId: TENANT_A, requestedBy: auftraggeber });
  });
}

const alsAblehnung = async (antwort) => {
  const meldung = await antwort.json().catch(() => ({}));
  return { status: antwort.status, jsonrpc: meldung.jsonrpc, fehlercode: meldung.error?.code, id: meldung.id };
};
const anrufAn = (ziel) =>
  toolCall("place_call", { to: ziel, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" });

for (const [fall, ausDerListe, einzeln, liste] of [
  ["nur einem Anrufauftrag", "+4915112340301", "+4915112340391", [anrufAn("+4915112340301")]],
  ["einem Anrufauftrag und einer weiteren Anfrage", "+4915112340302", "+4915112340392", [anrufAn("+4915112340302"), { jsonrpc: "2.0", id: 2, method: "tools/list" }]],
]) {
  test(`Eine Liste mit ${fall} wird mit 400 abgelehnt, und nur der danach einzeln beauftragte Anruf startet`, ZEITGRENZE, async () => {
    const token = await hermes.idp.sign({ sub: SUB_OHNE_LAUFENDE_ANRUFE });

    const ablehnung = await alsAblehnung(await toMcp(token, liste));
    const einzelauftragNachDerAblehnung = await readToolResult(await toMcp(token, anrufAn(einzeln)));

    assert.notEqual(einzelauftragNachDerAblehnung.isError, true, JSON.stringify(einzelauftragNachDerAblehnung));
    const { calls } = (await useTool(token, "list_calls", { language: "de" })).structuredContent;
    const angerufen = calls.map(({ counterparty }) => counterparty).filter((nummer) => [ausDerListe, einzeln].includes(nummer));
    assert.deepEqual({ ...ablehnung, angerufen }, { status: 400, jsonrpc: "2.0", fehlercode: -32600, id: null, angerufen: [einzeln] });
  });
}

test("Eine leere Liste wird mit 400 abgelehnt, und die Meldung verlangt genau eine Nachricht je Anfrage", ZEITGRENZE, async () => {
  const antwort = await toMcp(await hermes.idp.sign({ sub: SUB_A }), []);

  assert.deepEqual(await alsAblehnung(antwort.clone()), { status: 400, jsonrpc: "2.0", fehlercode: -32600, id: null });
  assert.match((await antwort.json()).error.message, /exactly one JSON-RPC message per request/);
});

for (const [fall, params] of [
  ["ohne Angaben", undefined],
  ["mit einer Zahl als Werkzeugname", { name: 5 }],
]) {
  test(`Ein Werkzeugaufruf ${fall} bekommt eine Fehlermeldung zu genau dieser Anfrage`, ZEITGRENZE, async () => {
    const antwort = await toMcp(await hermes.idp.sign({ sub: SUB_A }), { jsonrpc: "2.0", id: 7, method: "tools/call", params });

    assert.equal(antwort.status, 200);
    const meldung = await readRpcMessage(antwort);
    assert.deepEqual({ id: meldung.id, mitFehler: "error" in meldung, mitErgebnis: "result" in meldung }, { id: 7, mitFehler: true, mitErgebnis: false });
  });
}

for (const [fall, inhalt] of [
  ["leerem Inhalt", {}],
  ["einer Zahl als Methode", { jsonrpc: "2.0", id: 1, method: 5 }],
]) {
  test(`Eine angemeldete Anfrage mit ${fall} bekommt 400 als ungültige Meldung`, ZEITGRENZE, async () => {
    const antwort = await toMcp(await hermes.idp.sign({ sub: SUB_A }), inhalt);

    assert.equal(antwort.status, 400);
    assert.equal((await antwort.json()).error.code, -32700);
  });
}

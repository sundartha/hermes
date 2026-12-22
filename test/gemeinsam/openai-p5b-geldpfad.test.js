import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { registerTools } from "../../src/mcp-tools.js";
import { NOT_PLACED, failureReasonBase } from "../../src/telephony/failure-reason.ts";
import { CAP_FAILURE_REASON, BUDGET_FAILURE_REASON } from "../../src/telephony/call-lifecycle.ts";
import { MCP_BASE_INSTRUCTIONS } from "../../src/mcp-server-info.js";
import { FAILURE_REASON_TEXTS } from "../../src/i18n/failure-reason-texts.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
  stdioServerTransport,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const CALL_ID = "call_p5b";
const HTTP_OK = 200;
const HINWEIS_WERKZEUG_BERECHTIGUNG =
  "Note: live questions during the call only reach this chat if the connector's tool " +
  "permission is granted.";

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

async function startGatewayMock({ consultBody, callBody }) {
  const server = http.createServer((req, res) => {
    const body = req.url.includes("/consult") ? consultBody : callBody;
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function withGateway({ consultBody = null, callBody }, fn) {
  const mock = await startGatewayMock({ consultBody, callBody });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

const DONE_CONSULT = { event: "done", eventId: null, questions: [] };

function finishedCall(overrides = {}) {
  return {
    status: "failed",
    startedAt: "2026-09-01T10:00:00.000Z",
    endedAt: "2026-09-01T10:00:20.000Z",
    transcript: [],
    summary: null,
    objectiveAchieved: "unclear",
    failureReason: null,
    result: null,
    ...overrides,
  };
}

async function getCallStatusFailureReason(failureReason) {
  return withGateway({ callBody: finishedCall({ failureReason }) }, async () => {
    const handlers = captureTools({ identity: null, scopedTenant: "tenant_p5b", language: "de" });
    const result = await handlers.get("get_call_status")({ call_id: CALL_ID, language: "de" });
    return result.structuredContent.failure_reason;
  });
}

test("P5b (O-13 Teil 2, Fall A): get_call_status UND await_call_event liefern nur noch das Basis-Token, result_summary ist leer", async () => {
  const rohesToken = `${NOT_PLACED}:invite-403-D51`;
  const callBody = finishedCall({ failureReason: rohesToken });
  assert.equal(callBody.failureReason, rohesToken, "Mock traegt das volle Diagnose-Token");

  await withGateway({ consultBody: DONE_CONSULT, callBody }, async () => {
    const handlers = captureTools({
      identity: null,
      scopedTenant: "tenant_p5b",
      consultAllowed: true,
      language: "de",
    });

    const statusResult = await handlers.get("get_call_status")({ call_id: CALL_ID, language: "de" });
    assert.equal(statusResult.structuredContent.failure_reason, NOT_PLACED);

    const eventResult = await handlers.get("await_call_event")({
      call_id: CALL_ID,
      after_event_id: undefined,
    });
    assert.equal(eventResult.structuredContent.failure_reason, NOT_PLACED);
    const textBlock = eventResult.content[0].text;
    assert.ok(!textBlock.includes("invite-403"), "Textblock traegt das SIP-Detail nicht");
    assert.ok(!textBlock.includes("D51"), "Textblock traegt den Carrier-Code nicht");

    assert.equal(eventResult.structuredContent.result_summary, null, "das Ende eines gescheiterten Anrufs traegt keinen Satz, nur das Kennwort");
    assert.equal(eventResult.structuredContent.result_pending, false);
    assert.ok(!textBlock.includes(FAILURE_REASON_TEXTS.de.phrases[NOT_PLACED]), "kein Fehlschlagsatz im Textblock");
  });
});

test("P5b (O-13 Teil 2, Fall E): detailfreie Token reisen unveraendert durch - die Kuerzung nimmt nichts weg, was kein Detail ist", async () => {
  const tabelle = ["no-answer", "busy", "canceled", CAP_FAILURE_REASON, BUDGET_FAILURE_REASON, null];
  for (const token of tabelle) {
    const emitted = await getCallStatusFailureReason(token);
    assert.equal(emitted, token, `Token ${JSON.stringify(token)} bleibt unveraendert`);
  }
});

test("P5b (O-13 Teil 2, Fall B, HTTP): der echte Serverprozess kuerzt failure_reason im Tool-Output, /api/calls/:id traegt das volle Token weiter", async () => {
  const rohesToken = `${NOT_PLACED}:start-403`;
  const srv = await starteHermesAufPglite({
    seed: seedState({
      calls: [
        seedCall({
          id: CALL_ID,
          status: "failed",
          tenantId: BOOTSTRAP_TENANT_ID,
          transcript: [],
          failureReason: rohesToken,
        }),
      ],
    }),
  });
  try {
    const apiRes = await abrufMitFrist(`${srv.localUrl}/api/calls/${CALL_ID}`);
    const apiBody = await apiRes.json();
    assert.equal(apiBody.failureReason, rohesToken, "/api/calls/:id traegt das volle Token weiter");

    const toolRes = await mcpPost(
      `${srv.localUrl}/mcp`,
      null,
      toolCall("get_call_status", { call_id: CALL_ID, language: "en" }),
    );
    const toolResult = await readToolResult(toolRes);
    assert.notEqual(toolResult.isError, true, "Erfolgslauf ist kein Fehler");
    assert.equal(toolResult.structuredContent.failure_reason, NOT_PLACED);
  } finally {
    await srv.stop();
  }
});

test("P5b (O-13 Teil 2, Fall C, stdio): der echte stdio-Kindprozess kuerzt failure_reason ueber einen echten tools/call", async () => {
  const rohesToken = `${NOT_PLACED}:invite-403-D51`;
  const callBody = finishedCall({ failureReason: rohesToken });
  const mockServer = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(callBody));
  });
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const gatewayUrl = `http://127.0.0.1:${mockServer.address().port}`;

  const { transport, stderr } = stdioServerTransport({ GATEWAY_URL: gatewayUrl });
  const client = new Client({ name: "hermes-p5b-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_call_status",
      arguments: { call_id: CALL_ID, language: "en" },
    });
    assert.notEqual(result.isError, true, `Erfolgslauf ist kein Fehler (stderr: ${stderr.text})`);
    assert.equal(result.structuredContent.failure_reason, NOT_PLACED);
  } finally {
    await client.close();
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test("P5b (O-13 Teil 2, Fall D): der Riegel gegen teure Wiederwahl bleibt intakt - alles gegen die Konstante NOT_PLACED, nichts getippt", async () => {
  assert.ok(
    MCP_BASE_INSTRUCTIONS.includes(NOT_PLACED),
    "MCP_BASE_INSTRUCTIONS nennt NOT_PLACED",
  );
  assert.ok(
    MCP_BASE_INSTRUCTIONS.includes("get_call_result"),
    "Positiv-Kontrolle: get_call_result wird genannt",
  );

  const rohesToken = `${NOT_PLACED}:invite-403-D51`;
  const emitted = await getCallStatusFailureReason(rohesToken);
  assert.equal(emitted.startsWith(NOT_PLACED), true);
  assert.equal(emitted, NOT_PLACED);

  const tabelle = [
    `${NOT_PLACED}:invite-403-D51`,
    `${NOT_PLACED}:start-403`,
    "unreachable:invite-404",
    "result-unknown:poll-timeout",
    "failed:603",
    "brandneu-nie-gesehen:42",
  ];
  for (const roh of tabelle) {
    const wert = await getCallStatusFailureReason(roh);
    assert.equal(wert, failureReasonBase(roh), `Token ${roh}: geteilte Zerlegeregel`);
  }

  assert.notEqual(emitted, "not");
  assert.ok(NOT_PLACED.includes("-"), "NOT_PLACED traegt selbst einen Bindestrich");

  assert.ok(MCP_BASE_INSTRUCTIONS.includes(`"${NOT_PLACED}"`));
  assert.equal(emitted, NOT_PLACED);
});

async function placeCallText({ consultAllowed, language }) {
  return withGateway({ callBody: { preview: {}, confirmed: true, callId: "call_hint" } }, async () => {
    const handlers = captureTools({
      identity: null,
      scopedTenant: "tenant_p5b",
      consultAllowed,
      language,
    });
    const result = await handlers.get("place_call")({
      to: "+4915112345678",
      objective: "Test",
      opening_sentence: satzAusAuftrag("Test", language),
      language,
    });
    return result.content[0].text;
  });
}

test("P5b (O-27 Teil 2, Fall F): der Hinweis haengt weiterhin an jedem place_call-Ergebnis mit Consult, in JEDER unterstuetzten Sprache englisch", async () => {
  const hint = HINWEIS_WERKZEUG_BERECHTIGUNG;
  for (const language of SUPPORTED_LANGUAGES) {
    const withConsult = await placeCallText({ consultAllowed: true, language });
    assert.ok(withConsult.includes(hint), `Sprache ${language}: englischer Hinweis vorhanden mit Consult`);
    const withoutConsult = await placeCallText({ consultAllowed: false, language });
    assert.ok(
      !withoutConsult.includes(hint),
      `Sprache ${language}: kein Hinweis ohne Consult-Faehigkeit`,
    );
  }
});

const AUFFORDERUNGS_MARKER = {
  de: ["Zulassen", "muss"],
  en: ["Allow", "needs to be set"],
  fr: ["Autoriser", "doit être"],
};

const BESTAND_VORHER = {
  de:
    "Hinweis: Falls waehrend des Anrufs keine Live-Rueckfragen ankommen, muss die " +
    "Werkzeug-Berechtigung des Connectors auf 'Zulassen' stehen.",
  en:
    "Note: if no live questions arrive during the call, the connector's tool permission " +
    "needs to be set to 'Allow'.",
  fr:
    "Remarque : si aucune question en direct n'arrive pendant l'appel, l'autorisation " +
    "d'outil du connecteur doit être réglée sur « Autoriser ».",
};

const SACHINFORMATION_MARKER = {
  de: "Berechtigung",
  en: "permission",
  fr: "autorisation",
};

test("P5b (O-27 Teil 2, Fall G): keine Aufforderung in irgendeiner Sprachfassung, mit Positiv-Kontrolle gegen den Bestand", async () => {
  assert.deepEqual(
    Object.keys(AUFFORDERUNGS_MARKER).sort(),
    [...SUPPORTED_LANGUAGES].sort(),
  );

  for (const language of SUPPORTED_LANGUAGES) {
    const [wertLabel, modalverb] = AUFFORDERUNGS_MARKER[language];

    assert.ok(
      BESTAND_VORHER[language].includes(wertLabel),
      `${language}: Positiv-Kontrolle Wert-Label im Bestandstext`,
    );
    assert.ok(
      BESTAND_VORHER[language].includes(modalverb),
      `${language}: Positiv-Kontrolle Modalverb im Bestandstext`,
    );

    const neu = await placeCallText({ consultAllowed: true, language });
    assert.ok(!neu.includes(wertLabel), `${language}: kein Wert-Label 'Zulassen'/'Allow'/...`);
    assert.ok(!neu.includes(modalverb), `${language}: kein Modalverb 'muss'/'needs to be set'/...`);
    assert.ok(neu.includes(SACHINFORMATION_MARKER.en), `${language}: Gegenstand (permission) bleibt genannt`);
  }
});

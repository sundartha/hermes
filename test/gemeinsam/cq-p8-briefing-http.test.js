import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe, starteErfolgreicheAttrappe } from "./vorspann-fahrzeug.js";

const TO = "+4915112345678";
const ZWEITE_NUMMER = "+4915112345679";
const abbrechend = await starteAbbrechendeAttrappe("briefing", [BOOTSTRAP_TENANT_ID]);
const erfolgreich = await starteErfolgreicheAttrappe("briefing-ok", [BOOTSTRAP_TENANT_ID]);
after(() => Promise.all([abbrechend.close(), erfolgreich.close()]));

const FULL_BRIEFING_INPUT = Object.freeze({
  summary: "Kunde bittet um Verschiebung des Termins",
  recipient_relationship: "Stammfriseur",
  desired_outcome: "Neuer Termin am Freitagvormittag",
  key_facts: ["Name Mueller"],
});

const OWNER_CTX = { summary: "Owner-eigener Kontext" };
const OWNER_MANDATE = {
  decide_freely: "Termin an einem Werktag, bis 40 Euro",
  fallback_order: "zuerst Mittwoch, sonst Donnerstag",
  on_out_of_scope: "decline",
};
const BRIEFED_MANDATE_INPUT = Object.freeze({
  ...FULL_BRIEFING_INPUT,
  mandate: Object.freeze({
    decide_freely: "Vom Modell erfundener Spielraum",
    fallback_order: "Vom Modell erfundene Reihenfolge",
    on_out_of_scope: "take_message",
  }),
});

function anthropicToolMessage(input) {
  return {
    id: "msg_p8_http_mock",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content: [{ type: "tool_use", id: "tu_briefing", name: "hintergrund", input }],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 40, output_tokens: 30 },
  };
}

async function startBriefingMock(input = FULL_BRIEFING_INPUT) {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      requestCount += 1;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(anthropicToolMessage(input)));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requestCount: () => requestCount,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function startFailingBriefingMock({ status = 500, type = "api_error", message = "boom" } = {}) {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      requestCount += 1;
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ type: "error", error: { type, message } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requestCount: () => requestCount,
    close: () => new Promise((r) => server.close(r)),
  };
}

const BRIEFING_ON = {
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
};

function placeCall(srv, body = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", ...body }),
  });
}

const outboundCallsTo = async (srv) =>
  (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound" && c.to === TO);

test("HP1 place_call ohne context + Briefing an: persistiert alle vier Kontextfelder, context_received.summary=true", async () => {
  const anthropicMock = await startBriefingMock();
  const srv = await starteHermesAufPglite({
    env: { ...erfolgreich.env, ANTHROPIC_BASE_URL: anthropicMock.url, ...BRIEFING_ON },
  });
  try {
    const res = await placeCall(srv);
    assert.equal(res.status, 200, "Originate ueber den Voice-Mock erfolgreich");
    const json = await res.json();
    assert.equal(json.context_received.summary, true, "Abnahme (a): gebriefter Kontext kommt an");
    const calls = await outboundCallsTo(srv);
    assert.equal(calls.length, 1, "genau ein Call erzeugt");
    assert.deepEqual(calls[0].context, FULL_BRIEFING_INPUT, "voller gebriefter Kontext persistiert");
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

test("HP2 place_call MIT Owner-context: Mock-Request-Zaehler bleibt 0, persistierter Kontext == Owner-Eingabe (D2)", async () => {
  const anthropicMock = await startBriefingMock();
  const srv = await starteHermesAufPglite({
    env: { ...abbrechend.env, ANTHROPIC_BASE_URL: anthropicMock.url, ...BRIEFING_ON },
  });
  try {
    const res = await placeCall(srv, { context: OWNER_CTX });
    assert.equal(res.status, 500, "Owner passiert alle Gates, scheitert erst am Offline-Originate");
    const calls = await outboundCallsTo(srv);
    assert.equal(calls.length, 1, "genau ein Call erzeugt");
    assert.deepEqual(calls[0].context, OWNER_CTX, "Owner-Kontext bleibt unangetastet");
    assert.equal(anthropicMock.requestCount(), 0, "Owner-Kontext gewinnt -> kein Briefing-Request (D2)");
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

test("HP3 Briefing-Mock antwortet 500: Call wird trotzdem angelegt, context===null, mandate===null (Fail-Soft)", async () => {
  const anthropicMock = await startFailingBriefingMock();
  const srv = await starteHermesAufPglite({
    env: { ...abbrechend.env, ANTHROPIC_BASE_URL: anthropicMock.url, ...BRIEFING_ON },
  });
  try {
    const res = await placeCall(srv);
    assert.equal(res.status, 500, "Offline-Originate scheitert weiterhin (kein Netz zum echten Provider)");
    const calls = await outboundCallsTo(srv);
    assert.equal(calls.length, 1, "Anruf wird trotz gescheitertem Briefing nicht blockiert");
    assert.equal(calls[0].context, null, "kein Kontext bei gescheitertem Briefing");
    assert.equal(calls[0].mandate, null, "kein Mandat bei gescheitertem Briefing");
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

test("#8649: Anthropic lehnt das Briefing mit 402 (Guthaben leer) ab - der naechste Anruf fragt wieder Anthropic, beide Anrufe gehen raus", async () => {
  const anthropicMock = await startFailingBriefingMock({ status: 402, type: "billing_error", message: "credit balance is too low" });
  const srv = await starteHermesAufPglite({
    env: { ...erfolgreich.env, ANTHROPIC_BASE_URL: anthropicMock.url, ...BRIEFING_ON },
  });
  try {
    for (const [to, anfragen] of [[TO, 1], [ZWEITE_NUMMER, 2]]) {
      const res = await placeCall(srv, { to });
      assert.equal(res.status, 200, `Anruf an ${to} geht trotz abgelehntem Briefing raus`);
      assert.equal((await res.json()).deduplicated, false, `Anruf an ${to} ist ein eigener Anruf`);
      assert.equal(anthropicMock.requestCount(), anfragen, `Briefing-Anfragen an Anthropic nach dem Anruf an ${to}`);
    }
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

test("HP4 Flag PRECALL_BRIEFING_ENABLED aus: Mock-Zaehler 0, context===null (byte-identisches Bestandsverhalten)", async () => {
  const anthropicMock = await startBriefingMock();
  const srv = await starteHermesAufPglite({
    env: { ...abbrechend.env, ANTHROPIC_BASE_URL: anthropicMock.url, ASSISTANT_CONTEXT_ENABLED: "true", ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false" },
  });
  try {
    const res = await placeCall(srv);
    assert.equal(res.status, 500);
    const calls = await outboundCallsTo(srv);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].context, null);
    assert.equal(anthropicMock.requestCount(), 0, "Flag aus -> kein Briefing-Request (0 Kosten)");
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

test("HP5 Owner-mandate + Briefing liefert eigenes Mandat: persistiert wird das Owner-Mandat (D2)", async () => {
  const anthropicMock = await startBriefingMock(BRIEFED_MANDATE_INPUT);
  const srv = await starteHermesAufPglite({
    env: { ...abbrechend.env, ANTHROPIC_BASE_URL: anthropicMock.url, ...BRIEFING_ON },
  });
  try {
    const res = await placeCall(srv, { mandate: OWNER_MANDATE });
    assert.equal(res.status, 500, "Owner passiert alle Gates, scheitert erst am Offline-Originate");
    const calls = await outboundCallsTo(srv);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].mandate, OWNER_MANDATE, "Owner-Mandat gewinnt ueber das gebriefte Mandat");
    assert.deepEqual(
      calls[0].context,
      FULL_BRIEFING_INPUT,
      "Kontext kommt trotzdem vom Briefing (der Owner gab keinen context mit)",
    );
  } finally {
    await srv.stop();
    await anthropicMock.close();
  }
});

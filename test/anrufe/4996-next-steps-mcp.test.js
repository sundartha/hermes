import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { z } from "zod";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const CALL_ID = "call_4996_mcp";
const HTTP_OK = 200;

function captureTools(ctx) {
  const tools = new Map();
  const fakeServer = {
    registerTool(name, config, handler) {
      tools.set(name, { config, handler });
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return tools;
}

async function withGateway(callBody, fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(callBody));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await new Promise((resolve) => server.close(resolve));
  }
}

function endedCall(result) {
  return {
    status: "completed",
    transcript: [],
    summary: "Termin vereinbart.",
    objectiveAchieved: true,
    failureReason: null,
    result,
  };
}

function karte(overrides = {}) {
  return {
    outcome: "Termin steht.",
    commitments: [],
    counterpartyCommitments: [],
    openPoints: [],
    nextSteps: [],
    facts: [],
    ...overrides,
  };
}

async function getCallResult(callBody) {
  return withGateway(callBody, async () => {
    const tools = captureTools({ identity: null, scopedTenant: "tenant_4996", consultAllowed: true, language: "de" });
    const { config, handler } = tools.get("get_call_result");
    const reply = await handler({ call_id: CALL_ID, language: "de" });
    return { config, reply };
  });
}

test("get_call_result liefert next_steps strukturiert mit wer, was und bis wann", async () => {
  const schritte = [
    { who: "customer", what: "Termin mit Dr. X vereinbart, bitte in den Kalender eintragen", until: "2026-11-20T10:00" },
    { who: "counterparty", what: "Praxis ruft zurueck", until: null },
  ];
  const { reply } = await getCallResult(endedCall(karte({ nextSteps: schritte })));
  assert.deepEqual(reply.structuredContent.next_steps, schritte);
  const text = JSON.parse(reply.content[0].text);
  assert.deepEqual(text.next_steps, schritte);
});

test("get_call_result: ohne Schritte ist next_steps leer, bei Ergebniskarte ohne Feld und ohne Karte", async () => {
  const mitKarte = await getCallResult(endedCall(karte()));
  const { structuredContent, content } = mitKarte.reply;
  assert.deepEqual(structuredContent.next_steps, []);
  const textKarte = JSON.parse(content[0].text);
  assert.deepEqual(textKarte.next_steps, []);

  const altKarte = karte();
  delete altKarte.nextSteps;
  const ohneFeld = await getCallResult(endedCall(altKarte));
  assert.deepEqual(ohneFeld.reply.structuredContent.next_steps, []);

  const ohneKarte = await getCallResult(endedCall(null));
  assert.deepEqual(ohneKarte.reply.structuredContent.next_steps, []);
});

test("get_call_result: Text der Schritte laeuft durch die Maskierung gesperrter Daten", async () => {
  const { reply } = await getCallResult(
    endedCall(karte({ nextSteps: [{ who: "customer", what: "Karte 4111 1111 1111 1111 pruefen", until: null }] })),
  );
  const [schritt] = reply.structuredContent.next_steps;
  assert.deepEqual(schritt, { who: "customer", what: "Karte ****1111 pruefen", until: null });
});

test("Werkzeugvertrag: outputSchema von get_call_result nennt next_steps als Liste von wer, was, bis wann", async () => {
  const { config, reply } = await getCallResult(endedCall(karte()));
  const schema = z.object(config.outputSchema);
  const gut = { who: "customer", what: "x", until: "2026-11-20" };
  const base = reply.structuredContent;
  assert.ok(schema.safeParse({ ...base, next_steps: [gut, { ...gut, until: null }, { ...gut, who: null }] }).success);
  assert.ok(!schema.safeParse({ ...base, next_steps: [{ who: "customer", what: "x" }] }).success);
  assert.ok(!schema.safeParse({ ...base, next_steps: [{ ...gut, what: 5 }] }).success);
  assert.ok(!schema.safeParse({ ...base, next_steps: undefined }).success);
});

test("Werkzeugvertrag: die Beschreibung von get_call_result nennt next_steps und den fehlenden Kalendereintrag", async () => {
  const { config } = await getCallResult(endedCall(karte()));
  assert.match(config.description, /next_steps \(a list of \{who, what, until\}/);
  assert.match(config.description, /optional date or date-time/);
  assert.match(config.description, /Hermes enters nothing into any calendar/);
});

test("get_call_result: outputSchema verlangt reached und counterparty_answer, beide duerfen null sein", async () => {
  const { config, reply } = await getCallResult(endedCall(karte()));
  const schema = z.object(config.outputSchema);
  const base = reply.structuredContent;
  const antwort = { kind: "agreed", text: "Der Termin steht." };
  assert.ok(schema.safeParse({ ...base, reached: null, counterparty_answer: null }).success);
  assert.ok(schema.safeParse({ ...base, reached: "mailbox", counterparty_answer: antwort }).success);
  assert.ok(!schema.safeParse({ ...base, reached: undefined }).success);
  assert.ok(!schema.safeParse({ ...base, counterparty_answer: undefined }).success);
  assert.ok(!schema.safeParse({ ...base, counterparty_answer: { kind: "agreed" } }).success);
  assert.ok(!schema.safeParse({ ...base, counterparty_answer: { text: "Der Termin steht." } }).success);
});

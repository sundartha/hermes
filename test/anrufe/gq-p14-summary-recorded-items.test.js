import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const OWNER = "Jonas Beispiel";
const GOAL = "Inspektionstermin fuer das Fahrzeug vereinbaren";
const { summaryInput: BESCHRIFTUNG_DE } = LOCALES.de.prompt;
const ANRUFDATUM = BESCHRIFTUNG_DE.callDateLabel;
const TRANSCRIPT = [
  { role: "agent", text: "Welches Fahrzeugmodell ist es denn?" },
  { role: "caller", text: "Das muessten Sie mir sagen." },
];

const MOCK = { summary: "Zusammenfassung.", actionItems: [], objective_achieved: "unclear" };

function anthropicMessage() {
  return {
    id: "msg_gqp14_mock",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: JSON.stringify(MOCK) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  };
}

let server;
let lastRequest = null;
let store, sprachdienste;

server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    lastRequest = JSON.parse(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(anthropicMessage()));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-gqp14-key";

const calls = [
  seedCall({ id: "call_gqp14_de", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_fr", goal: GOAL, transcript: TRANSCRIPT, language: "fr" }),
];
const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/testdatenbank-bestand.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(
  db,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls,
  }),
);
for (const anruf of calls) await speicher.attachActiveCall(anruf.id);
await import("../../src/config.ts");
store = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
sprachdienste = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste();

after(async () => {
  await new Promise((r) => server.close(r));
});

const userContent = () => lastRequest.messages[0].content;
async function eingabeFuer(call, startedAt, createdAt) {
  await sprachdienste.summarizeCall({ ...call, id: "call_6028_ohne_notizen", transcript: TRANSCRIPT, startedAt, createdAt });
  return userContent();
}

test("6028-1: die Zusammenfassung eines französischen Anrufs bekommt Richtung, Auftrag, Anruftag samt Zeitzone und beide Sprecher mit französischer Beschriftung", async () => {
  const call = await store.leseCall("call_gqp14_fr");
  const zeilen = (await eingabeFuer(call, "2026-03-10T08:30:00Z", undefined)).split("\n");
  const { directionLabel, goalLabel, callDateLabel, agentRole, callerRole } = LOCALES.fr.prompt.summaryInput;
  const erwartet = [
    `${directionLabel} outbound`,
    `${goalLabel} Inspektionstermin fuer das Fahrzeug vereinbaren`,
    `${callDateLabel} Tuesday, 10 March 2026 (Europe/Berlin)`,
    `${agentRole}: Welches Fahrzeugmodell ist es denn?`,
    `${callerRole}: Das muessten Sie mir sagen.`,
  ];
  assert.deepEqual(zeilen.filter((zeile) => erwartet.includes(zeile)), erwartet);
});

test("6028-1c: die Zusammenfassung eines eingehenden Anrufs bekommt die Richtung inbound", async () => {
  const call = await store.leseCall("call_gqp14_fr");
  const [ersteZeile] = (await eingabeFuer({ ...call, direction: "inbound" }, "2026-03-10T08:30:00Z", undefined)).split("\n");
  const { directionLabel } = LOCALES.fr.prompt.summaryInput;
  assert.equal(ersteZeile, `${directionLabel} inbound`);
});

test("6028-2: ohne startedAt gilt createdAt, ohne beides entfaellt die Zeile", async () => {
  const call = await store.leseCall("call_gqp14_de");
  const mitErstellung = await eingabeFuer(call, undefined, "2026-03-10T08:30:00Z");
  assert.ok(mitErstellung.includes(`\n${ANRUFDATUM} Tuesday, 10 March 2026 (Europe/Berlin)\n`), mitErstellung);
  const ohne = await eingabeFuer(call, undefined, undefined);
  assert.ok(!ohne.includes(ANRUFDATUM), ohne);
});

test("6028-3: Wochentag und Datum gelten in der Zeitzone des Mandanten, auch wenn in UTC schon oder noch ein anderer Tag ist", async () => {
  const call = await store.leseCall("call_gqp14_de");
  const berlin = await eingabeFuer(call, "2026-03-10T23:30:00Z", undefined);
  assert.ok(berlin.includes("Wednesday, 11 March 2026 (Europe/Berlin)"), berlin);
  await store.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: "America/New_York" });
  try {
    const newYork = await eingabeFuer(call, "2026-03-10T02:30:00Z", undefined);
    assert.ok(newYork.includes("Monday, 9 March 2026 (America/New_York)"), newYork);
  } finally {
    await store.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: null });
  }
});

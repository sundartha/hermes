import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";
const GOAL = "Inspektionstermin fuer das Fahrzeug vereinbaren";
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
  seedCall({ id: "call_gqp14_en", goal: GOAL, transcript: TRANSCRIPT, language: "en" }),
  seedCall({ id: "call_gqp14_fr", goal: GOAL, transcript: TRANSCRIPT, language: "fr" }),
];
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/pglite-bestand.js");
const { speicher, db } = await oeffneFassadeAufPglite();
await saeeBestand(
  db,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls,
  }),
);
for (const anruf of calls) await speicher.attachActiveCall(anruf.id);
await import("../../src/config.ts");
store = await import("../../src/store/eingang.js");
sprachdienste = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste();

after(async () => {
  await new Promise((r) => server.close(r));
});

const userContent = () => lastRequest.messages[0].content;
async function eingabeFuer(call, startedAt, createdAt) {
  await sprachdienste.summarizeCall({ ...call, id: "call_6028_ohne_notizen", transcript: TRANSCRIPT, startedAt, createdAt });
  return userContent();
}

test("6028-1: Wochentag, Datum und Zeitzone des Anrufs stehen als eigene Zeile zwischen Auftrag und Transkript", async () => {
  const call = await store.leseCall("call_gqp14_de");
  const inhalt = await eingabeFuer(call, "2026-03-10T08:30:00Z", undefined);
  assert.equal(
    inhalt,
    `Richtung: outbound\nAuftrag: ${GOAL}\nAnrufdatum: Tuesday, 10 March 2026 (Europe/Berlin)\n\nTRANSKRIPT:\nAGENT: ${TRANSCRIPT[0].text}\nANRUFER: ${TRANSCRIPT[1].text}`,
  );
});

test("6028-1b: die Beschriftung der Zeile folgt der Sprache des Anrufs", async () => {
  const en = await eingabeFuer(await store.leseCall("call_gqp14_en"), "2026-03-10T08:30:00Z", undefined);
  assert.ok(en.includes("\nCall date: Tuesday, 10 March 2026 (Europe/Berlin)\n"));
  const fr = await eingabeFuer(await store.leseCall("call_gqp14_fr"), "2026-03-10T08:30:00Z", undefined);
  assert.ok(fr.includes("\nDate de l'appel : Tuesday, 10 March 2026 (Europe/Berlin)\n"));
});

test("6028-2: ohne startedAt gilt createdAt, ohne beides entfaellt die Zeile", async () => {
  const call = await store.leseCall("call_gqp14_de");
  const mitErstellung = await eingabeFuer(call, undefined, "2026-03-10T08:30:00Z");
  assert.ok(mitErstellung.includes("\nAnrufdatum: Tuesday, 10 March 2026 (Europe/Berlin)\n"));
  const ohne = await eingabeFuer(call, undefined, undefined);
  assert.ok(!ohne.includes("Anrufdatum"));
  assert.equal(ohne, `Richtung: outbound\nAuftrag: ${GOAL}\n\nTRANSKRIPT:\nAGENT: ${TRANSCRIPT[0].text}\nANRUFER: ${TRANSCRIPT[1].text}`);
});

test("6028-3: Wochentag und Datum gelten in der Zeitzone des Mandanten, auch wenn in UTC schon oder noch ein anderer Tag ist", async () => {
  const call = await store.leseCall("call_gqp14_de");
  const berlin = await eingabeFuer(call, "2026-03-10T23:30:00Z", undefined);
  assert.ok(berlin.includes("Anrufdatum: Wednesday, 11 March 2026 (Europe/Berlin)"));
  await store.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: "America/New_York" });
  try {
    const newYork = await eingabeFuer(call, "2026-03-10T02:30:00Z", undefined);
    assert.ok(newYork.includes("Anrufdatum: Monday, 9 March 2026 (America/New_York)"));
  } finally {
    await store.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: null });
  }
});

const ZUSAMMENFASSUNGS_EINGABE = {
  de: [
    "Richtung: outbound",
    "Auftrag: Inspektionstermin fuer das Fahrzeug vereinbaren",
    "Anrufdatum: Tuesday, 10 March 2026 (Europe/Berlin)",
    "",
    "TRANSKRIPT:",
    "AGENT: Welches Fahrzeugmodell ist es denn?",
    "ANRUFER: Das muessten Sie mir sagen.",
  ].join("\n"),
  en: [
    "Direction: outbound",
    "Task: Inspektionstermin fuer das Fahrzeug vereinbaren",
    "Call date: Tuesday, 10 March 2026 (Europe/Berlin)",
    "",
    "TRANSCRIPT:",
    "AGENT: Welches Fahrzeugmodell ist es denn?",
    "CALLER: Das muessten Sie mir sagen.",
  ].join("\n"),
  fr: [
    "Sens : outbound",
    "Mission : Inspektionstermin fuer das Fahrzeug vereinbaren",
    "Date de l'appel : Tuesday, 10 March 2026 (Europe/Berlin)",
    "",
    "TRANSCRIPTION :",
    "ASSISTANT: Welches Fahrzeugmodell ist es denn?",
    "APPELANT: Das muessten Sie mir sagen.",
  ].join("\n"),
};

for (const [lang, erwartet] of Object.entries(ZUSAMMENFASSUNGS_EINGABE)) {
  test(`GQ-P14-8 ${lang}: der Text an das Sprachmodell ist byte-gleich`, async () => {
    assert.equal(await eingabeFuer(await store.leseCall(`call_gqp14_${lang}`), "2026-03-10T08:30:00Z", undefined), erwartet);
  });
}

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const CALL_ID = "call_al_p11";
const INBOUND_ID = "call_al_p11_inbound";
const UNLESBAR_ANRUF = "call_al_p11_unlesbar";
const UNLESBAR_ID = "call_al_p11_unlesbar_aufgabe";
const ANBIETER_TEXT_ANRUF = "call_al_p11_anbieter_text";
const UMHUELLT_ID = "call_al_p11_umhuellt";
const OWNER = "Jonas Beispiel";
const GOAL = "Termin fuer eine Beratung vereinbaren";
const TRANSCRIPT = [
  { role: "agent", text: "Koennen wir einen Beratungstermin vereinbaren?" },
  { role: "caller", text: "Ja, Dienstag 14 Uhr passt." },
];
const MODELL_ANTWORT = {
  summary: "Termin vereinbart.",
  reached: "person",
  counterparty_answer: null,
  next_steps: [],
};

function anthropicMessage(decision) {
  return {
    id: "msg_al_p11_mock",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: typeof decision === "string" ? decision : JSON.stringify(decision) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  };
}

let server;
let anfragenAnDenAnbieter = 0;
let mockDecision = MODELL_ANTWORT;
let summarizeCall, store;

server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    anfragenAnDenAnbieter += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(anthropicMessage(mockDecision)));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-al-p11-key";
const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { saeeBestand, leseBestand } = await import("../gemeinsam/testdatenbank-bestand.js");
const { speicher, db: datenbank } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(
  datenbank,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls: [
      ...[CALL_ID, UNLESBAR_ANRUF, UNLESBAR_ID, ANBIETER_TEXT_ANRUF, UMHUELLT_ID].map((id) =>
        seedCall({ id, direction: "outbound", goal: GOAL, transcript: TRANSCRIPT }),
      ),
      seedCall({ id: "call_json_migration" }),
      seedCall({ id: INBOUND_ID, direction: "inbound", from: "+491701111111", to: "+491700000000", status: "active", transcript: TRANSCRIPT }),
    ],
  }),
);
for (const callId of [CALL_ID, UMHUELLT_ID, UNLESBAR_ID, "call_json_migration", INBOUND_ID]) await speicher.leseCall(callId);
store = speicher;
({ summarizeCall } = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste());

after(async () => {
  await new Promise((r) => server.close(r));
});

test("AL-P11-10a: Bestands-Call (aus seedCall, ohne result-Feld) migriert beim ersten load() auf result===null", async () => {
  const migrated = await store.leseCall("call_json_migration");
  assert.equal(migrated.result, null, "Bestands-Call ohne result-Feld migriert auf null");
});

test("AL-P11-10b: das bestaetigt geschriebene result steht danach in der Datenbank, nicht nur im Speicher", async () => {
  const result = { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin fest." }, nextSteps: [] };
  await store.zusammenfassungAbschliessen("call_json_migration", { summary: "Termin vereinbart.", result, actionItems: [] });

  const onDisk = await leseBestand(datenbank);
  const onDiskCall = onDisk.calls.find((c) => c.id === "call_json_migration");
  assert.deepEqual(onDiskCall.result, result, "result ist auf Platte persistiert");
});

test("AL-P11-11: pg-Durchstich - result ueberlebt den Neustart UND den naechsten Schreibvorgang der neuen Instanz", async () => {
  const { makePgTestStore } = await import("../pg-helpers.js");
  const { store: pgStore, db } = await makePgTestStore();
  const call = pgStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await pgStore.persistCall(call.id);
  const result = { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Termin fest." }, nextSteps: [] };
  await pgStore.zusammenfassungAbschliessen(call.id, { summary: "Termin vereinbart.", result, actionItems: [] });

  const runner1 = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const { makePgStore } = await import("../../src/store/pg.js");
  const reopened1 = makePgStore(runner1);
  await reopened1.init();
  assert.deepEqual((await reopened1.leseCall(call.id)).result, result, "result ueberlebt den ersten Neustart");

  await reopened1.recordCallControlId(call.id, "cc_spaeter");

  const runner2 = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const reopened2 = makePgStore(runner2);
  await reopened2.init();
  assert.deepEqual(
    (await reopened2.leseCall(call.id)).result,
    result,
    "result ueberlebt auch den naechsten Schreibvorgang und einen zweiten Neustart",
  );
});

const ABGESCHNITTEN = '{"summary": "Der Anrufer wollte';

test("unlesbare Modellantwort: die Zusammenfassung scheitert, call.summary bleibt null und enthaelt nicht den Antworttext", async () => {
  mockDecision = ABGESCHNITTEN;
  const call = await store.leseCall(UNLESBAR_ANRUF);
  call.summary = null;
  await assert.rejects(summarizeCall(call), "eine unlesbare Antwort ist eine gescheiterte Zusammenfassung, damit der Minutenlauf sie nachholt");
  mockDecision = MODELL_ANTWORT;
  assert.equal((await store.leseCall(UNLESBAR_ANRUF)).summary, null);
});

test("unlesbare Modellantwort: die Zusammenfassung scheitert, am Anruf entsteht keine Aufgabe", async () => {
  mockDecision = ABGESCHNITTEN;
  const anfragenVorher = anfragenAnDenAnbieter;
  await assert.rejects(summarizeCall(await store.leseCall(UNLESBAR_ID)));
  mockDecision = MODELL_ANTWORT;
  assert.ok(anfragenAnDenAnbieter > anfragenVorher, "das Modell muss gefragt worden sein, sonst prueft der Test nichts");
  assert.deepEqual(await aufgabenAmAnruf(store, UNLESBAR_ID), []);
});

test("Modellantwort mit Text und Codezaun um das JSON: Zusammenfassung und Aufgabe werden trotzdem gespeichert", async () => {
  const antwort = JSON.stringify({ summary: "Umhuellt.", next_steps: [{ who: "customer", what: "Unterlagen mitbringen", until: null }] });
  mockDecision = `Hier ist die Auswertung:\n\`\`\`json\n${antwort}\n\`\`\`\nIch hoffe, das hilft.`;
  const call = await store.leseCall(UMHUELLT_ID);
  call.summary = null;
  await summarizeCall(call);
  mockDecision = MODELL_ANTWORT;
  assert.equal((await store.leseCall(UMHUELLT_ID)).summary, "Umhuellt.");
  assert.deepEqual((await aufgabenAmAnruf(store, UMHUELLT_ID)).map((aufgabe) => aufgabe.text), ["Unterlagen mitbringen"]);
});

test("leeres Transkript: keine Zusammenfassung und keine bezahlte Anfrage an den Anbieter", async () => {
  const call = await store.leseCall(CALL_ID);
  const anfragenVorher = anfragenAnDenAnbieter;
  assert.equal(await summarizeCall({ ...call, transcript: [] }), null);
  assert.equal(anfragenAnDenAnbieter, anfragenVorher);
});

test("unlesbare Modellantwort: die Zusammenfassung scheitert, ein Anbieter-Text bleibt unveraendert stehen", async () => {
  mockDecision = ABGESCHNITTEN;
  await store.recordProviderCallResult(ANBIETER_TEXT_ANRUF, { summary: "Anbieter-Text" });
  const call = await store.leseCall(ANBIETER_TEXT_ANRUF);
  await assert.rejects(summarizeCall(call), "die Kurzfassung des Anbieters macht eine unlesbare Antwort nicht zu einer fertigen Zusammenfassung");
  mockDecision = MODELL_ANTWORT;
  assert.equal((await store.leseCall(ANBIETER_TEXT_ANRUF)).summary, "Anbieter-Text");
});

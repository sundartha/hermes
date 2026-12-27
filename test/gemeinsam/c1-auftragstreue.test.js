import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";
const CALL_ID = "call_c1";
const ANRUF = {
  de: "call_c1_de",
  en: "call_c1_en",
  fr: "call_c1_fr",
  schritte: "call_c1_schritte",
  ohneSchritte: "call_c1_ohne_schritte",
};

const GOAL = "Paket-Lieferung auf Freitag verschieben";
const TRANSCRIPT = [
  { role: "agent", text: "Koennen wir die Lieferung auf Freitag verschieben?" },
  { role: "caller", text: "Ja, Freitag passt, erledigt." },
  { role: "agent", text: "Soll ich dazu einen Erinnerungstermin eintragen?" },
  { role: "caller", text: "Nein danke." },
];

const MOCK_DECISION = { summary: "Auftrag erfuellt." };

function anthropicMessage() {
  return {
    id: "msg_c1_mock",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: JSON.stringify(MOCK_DECISION) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  };
}

let server;
let lastRequest = null;
let summarizeCall, store;

async function umgebungAufbauen() {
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
  process.env.ANTHROPIC_API_KEY = "test-c1-key";
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  const { saeeBestand } = await import("./pglite-bestand.js");
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
      calls: [CALL_ID, ...Object.values(ANRUF)].map((id) =>
        seedCall({ id, direction: "outbound", goal: GOAL, transcript: TRANSCRIPT }),
      ),
    }),
  );
  await speicher.leseCall(CALL_ID);
  store = speicher;
  ({ summarizeCall } = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste());
}
await umgebungAufbauen();

beforeEach(() => {
  lastRequest = null;
});

after(async () => {
  await new Promise((r) => server.close(r));
});

const GEFRAGT = ["summary", "reached", "counterparty_answer", "quote", "next_steps", "who", "what", "until"];
const NICHT_GEFRAGT = ["objective_achieved", "outcome", "next_step", "commitments", "counterparty_commitments", "open_points", "facts", "evidence", "actionItems"];

for (const lang of ["de", "en", "fr"]) {
  test(`summarizeCall (${lang}) fragt das Modell nur nach Zusammenfassung, wer erreicht wurde, Zusage oder Absage mit Zitat und nächsten Schritten`, async () => {
    const call = await store.leseCall(ANRUF[lang]);
    call.language = lang;
    await summarizeCall(call);
    assert.ok(lastRequest, `${lang}: das Modell wurde nicht gefragt`);
    const nennt = (feld) => lastRequest.system.includes(`"${feld}"`);
    assert.deepEqual(GEFRAGT.filter((feld) => !nennt(feld)), [], `${lang}: diese Angaben fehlen in der Anfrage`);
    assert.deepEqual(NICHT_GEFRAGT.filter(nennt), [], `${lang}: diese Angaben speichert Hermes nicht, die Anfrage verlangt sie trotzdem`);
  });
}

test("summarizeCall legt next_steps der Modell-Antwort strukturiert in die Ergebnis-Karte", async () => {
  const schritt = {
    who: "customer",
    what: "Termin mit Dr. X, bitte in den Kalender eintragen",
    until: "2026-11-20T10:00",
  };
  Object.assign(MOCK_DECISION, { next_steps: [schritt] });
  const call = await store.leseCall(ANRUF.schritte);
  try {
    await summarizeCall(call);
  } finally {
    delete MOCK_DECISION.next_steps;
  }
  assert.deepEqual((await store.leseCall(ANRUF.schritte)).result.nextSteps, [schritt]);
});

test("summarizeCall ohne next_steps in der Modell-Antwort speichert die Schritte als unbekannt, nicht als leere Liste", async () => {
  await summarizeCall(await store.leseCall(ANRUF.ohneSchritte));
  assert.deepEqual((await store.leseCall(ANRUF.ohneSchritte)).result.nextSteps, null);
});

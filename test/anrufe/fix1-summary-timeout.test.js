import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { readFileSync } from "node:fs";
import { seedState, seedCall } from "../helpers.js";
import { gebauteKonfiguration } from "../gemeinsam/gebaute-konfiguration.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { BEENDET, OFFEN, gestellteZeit } from "../rueckfrage/warten-mit-stehender-uhr.js";

const OWNER = "Jonas Beispiel";
const CALL_ID = "call_fix1";
const LANGSAMER_ANRUF = "call_fix1_langsam";
const GOAL = "Rueckruf vereinbaren";
const TRANSCRIPT = [
  { role: "agent", text: "Koennen wir einen Rueckruftermin vereinbaren?" },
  { role: "caller", text: "Ja, gerne morgen Vormittag." },
];

const ZEITGRENZE_MS = 120_000;

const MOCK_DECISION = { summary: "Rueckruf vereinbart.", actionItems: [], objective_achieved: true };

function anthropicMessage() {
  return {
    id: "msg_fix1_mock",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: JSON.stringify(MOCK_DECISION) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  };
}

let summarizeCall, store, LlmUnavailableError;

const angekommen = new EventEmitter();
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => angekommen.emit("anfrage", res));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-fix1-key";
const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/testdatenbank-bestand.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(
  db,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls: [CALL_ID, LANGSAMER_ANRUF].map((id) =>
      seedCall({ id, direction: "outbound", goal: GOAL, transcript: TRANSCRIPT }),
    ),
  }),
);
for (const id of [CALL_ID, LANGSAMER_ANRUF]) await speicher.attachActiveCall(id);
await import("../../src/config.ts");
store = await import("../../src/store/eingang.js");
({ summarizeCall } = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste());
({ LlmUnavailableError } = await import("../../src/elevenlabs/llm/registry.ts"));

after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

async function stelleZusammenfassungAn(id) {
  const anfrage = once(angekommen, "anfrage");
  const zusammenfassung = summarizeCall(await store.leseCall(id));
  const [res] = await anfrage;
  return { zusammenfassung, res };
}

test("Die Zusammenfassung nach dem Anruf wartet 20 Sekunden auf das Modell", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeit = gestellteZeit(t);

  await t.test("FIX1-1: antwortet das Modell erst nach 19 Sekunden, ist die Zusammenfassung trotzdem da", async () => {
    const { zusammenfassung, res } = await stelleZusammenfassungAn(CALL_ID);
    await zeit.vergehen(19_000);
    assert.equal(await zeit.stand(zusammenfassung), OFFEN, "nach 19 Sekunden wartet der Aufruf noch");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(anthropicMessage()));
    assert.equal((await zusammenfassung).summary, "Rueckruf vereinbart.");
  });

  await t.test("FIX1-2: antwortet das Modell bis 20 Sekunden nicht, bricht der Aufruf mit retries-exhausted ab", async () => {
    const { zusammenfassung } = await stelleZusammenfassungAn(LANGSAMER_ANRUF);
    await zeit.vergehen(19_999);
    assert.equal(await zeit.stand(zusammenfassung), OFFEN, "eine Millisekunde vor 20 Sekunden wartet der Aufruf noch");
    await zeit.vergehen(1);
    assert.equal(await zeit.stand(zusammenfassung), BEENDET, "nach 20 Sekunden ist der Aufruf beendet");
    await assert.rejects(zusammenfassung, (e) => e instanceof LlmUnavailableError && e.reason === "retries-exhausted");
  });
});

const SPRECHPFAD_TIMEOUT_MS = 3500;
const ZUSAMMENFASSUNG_TIMEOUT_MS = 20000;

test("FIX1-3: der Sprechpfad-Timeout bleibt unveraendert 3500 ms (Code-Fallback + Doku-Parity)", () => {
  assert.deepEqual(
    gebauteKonfiguration(
      { LLM_REQUEST_TIMEOUT_MS: undefined, CALL_SUMMARY_TIMEOUT_MS: undefined },
      ["llm.llmRequestTimeoutMs", "llm.summaryTimeoutMs"],
    ),
    { "llm.llmRequestTimeoutMs": SPRECHPFAD_TIMEOUT_MS, "llm.summaryTimeoutMs": ZUSAMMENFASSUNG_TIMEOUT_MS },
  );

  const envExample = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  assert.match(envExample, /^CALL_SUMMARY_TIMEOUT_MS=20000$/m);
});

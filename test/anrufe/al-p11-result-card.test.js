import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  RESULT_LIST_MAX_ITEMS,
  RESULT_TEXT_MAX_CHARS,
  RESULT_EVIDENCE_MAX_ITEMS,
  RESULT_EVIDENCE_MAX_CHARS,
  evidenceRetentionEnabled,
  normalizeCallResult,
  stripResultEvidence,
} from "../../src/begriffe/call-result.ts";
import { purgeExpiredResultEvidence, pruneOldData } from "../../src/store/state-ops.js";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();

test("AL-P11-1: Modell-Antwort ohne die neuen Keys -> normalizeCallResult(...) === null (byte-identische Persistenz)", () => {
  const parsed = { summary: "Kurz.", actionItems: [], objective_achieved: true };
  assert.equal(normalizeCallResult(parsed, { evidenceAllowed: false }), null);
});

test("AL-P11-2: Kappung auf 3 Listeneintraege / 200 Zeichen / [] bei Nicht-Array", () => {
  const longOutcome = "x".repeat(400);
  const parsed = {
    outcome: longOutcome,
    commitments: ["a", "b", "c", "d", "e"],
    open_points: "kein Array",
  };
  const card = normalizeCallResult(parsed, { evidenceAllowed: false });
  assert.equal(card.outcome.length, RESULT_TEXT_MAX_CHARS);
  assert.equal(card.commitments.length, RESULT_LIST_MAX_ITEMS);
  assert.deepEqual(card.commitments, ["a", "b", "c"]);
  assert.deepEqual(card.openPoints, []);
});

test("AL-P11-3: evidenceAllowed=false + 4 Zitate im Modell-Output -> KEIN evidence-Key im Ergebnis (O5-Riegel)", () => {
  const parsed = {
    outcome: "Termin vereinbart.",
    evidence: ["Zitat 1", "Zitat 2", "Zitat 3", "Zitat 4"],
  };
  const card = normalizeCallResult(parsed, { evidenceAllowed: false });
  assert.ok(!("evidence" in card), "evidence darf bei evidenceAllowed=false gar nicht existieren");
});

test("AL-P11-4: evidenceAllowed=true + 4 Zitate -> genau 2, je <= 160 Zeichen (O5-Obergrenze)", () => {
  const parsed = {
    outcome: "Termin vereinbart.",
    evidence: ["Zitat 1", "Zitat 2", "Zitat 3", "Zitat 4"],
  };
  const card = normalizeCallResult(parsed, { evidenceAllowed: true });
  assert.equal(card.evidence.length, RESULT_EVIDENCE_MAX_ITEMS);
  assert.deepEqual(card.evidence, ["Zitat 1", "Zitat 2"]);
  assert.ok(card.evidence.every((e) => e.length <= RESULT_EVIDENCE_MAX_CHARS));
});

test("AL-P11-5: evidenceRetentionEnabled(privacy) spiegelt evidenceRetentionDays > 0", () => {
  assert.equal(evidenceRetentionEnabled({ evidenceRetentionDays: 0 }), false);
  assert.equal(evidenceRetentionEnabled({ evidenceRetentionDays: 7 }), true);
});

const CALL_ID = "call_al_p11";
const INBOUND_ID = "call_al_p11_inbound";
const ZITAT_ANRUF = "call_al_p11_zitat";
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
const MOCK_DECISION_WITH_CARD = {
  summary: "Termin vereinbart.",
  actionItems: [],
  objective_achieved: true,
  outcome: "Termin am Dienstag um 14 Uhr vereinbart.",
  commitments: ["Termin bestaetigt"],
  counterparty_commitments: [],
  open_points: [],
  next_step: null,
  facts: [],
  evidence: ["Dienstag 14 Uhr passt."],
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
let lastRequest = null;
let anfragenAnDenAnbieter = 0;
let mockDecision = MOCK_DECISION_WITH_CARD;
let summarizeCall, store, configModule;

server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    lastRequest = JSON.parse(body);
    anfragenAnDenAnbieter += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(anthropicMessage(mockDecision)));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-al-p11-key";
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { saeeBestand, leseBestand } = await import("../gemeinsam/pglite-bestand.js");
const { speicher, db: datenbank } = await oeffneFassadeAufPglite();
await saeeBestand(
  datenbank,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls: [
      ...[CALL_ID, ZITAT_ANRUF, UNLESBAR_ANRUF, UNLESBAR_ID, ANBIETER_TEXT_ANRUF, UMHUELLT_ID].map((id) =>
        seedCall({ id, direction: "outbound", goal: GOAL, transcript: TRANSCRIPT }),
      ),
      seedCall({ id: "call_json_migration" }),
      seedCall({ id: INBOUND_ID, direction: "inbound", from: "+491701111111", to: "+491700000000", status: "active", transcript: TRANSCRIPT }),
    ],
  }),
);
await speicher.zustandNachladen();
for (const callId of [CALL_ID, UMHUELLT_ID, UNLESBAR_ID, "call_json_migration", INBOUND_ID]) await speicher.leseCall(callId);
configModule = await import("../../src/config.ts");
store = speicher;
({ summarizeCall } = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste());

after(async () => {
  await new Promise((r) => server.close(r));
});

test("AL-P11-6: summarizeCall setzt call.result additiv, laesst summary/objectiveAchieved unveraendert", async () => {
  mockDecision = MOCK_DECISION_WITH_CARD;
  await summarizeCall(await store.leseCall(CALL_ID));
  const call = await store.leseCall(CALL_ID);
  assert.equal(call.summary, "Termin vereinbart.");
  assert.equal(call.objectiveAchieved, true);
  assert.ok(call.result, "call.result muss gesetzt sein");
  assert.equal(call.result.outcome, "Termin am Dienstag um 14 Uhr vereinbart.");
  assert.deepEqual(call.result.commitments, ["Termin bestaetigt"]);
});

test("AL-P11-7: EVIDENCE_RETENTION_DAYS steuert die Zitat-Klausel im gesendeten Prompt", async () => {
  const call = await store.leseCall(ZITAT_ANRUF);
  const originalDays = configModule.config.privacy.evidenceRetentionDays;

  configModule.config.privacy.evidenceRetentionDays = 0;
  await summarizeCall(call);
  assert.ok(
    !lastRequest.system.includes("evidence"),
    "bei evidenceRetentionDays=0 darf die Zitat-Klausel nicht im Prompt stehen",
  );

  configModule.config.privacy.evidenceRetentionDays = 7;
  await summarizeCall(call);
  assert.ok(
    lastRequest.system.includes("evidence"),
    "bei evidenceRetentionDays=7 muss die Zitat-Klausel im Prompt stehen",
  );

  configModule.config.privacy.evidenceRetentionDays = originalDays;
});

test("AL-P11-8: purgeExpiredResultEvidence entfernt nur evidence, behaelt outcome/facts; laufender Call unberuehrt; days=0 -> alles faellt", () => {
  const s = {
    calls: [
      {
        id: "c_old",
        endedAt: daysAgo(10),
        result: { outcome: "Termin fest.", facts: ["Preis 55 EUR"], evidence: ["woertliches Zitat"] },
      },
      {
        id: "c_active",
        endedAt: null,
        result: { outcome: "laeuft noch", evidence: ["woertliches Zitat"] },
      },
    ],
  };
  const purged = purgeExpiredResultEvidence(s, 7);
  assert.equal(purged, 1, "genau der beendete Alt-Call zaehlt");
  assert.ok(!("evidence" in s.calls[0].result), "evidence ist weg");
  assert.equal(s.calls[0].result.outcome, "Termin fest.", "outcome bleibt stehen");
  assert.deepEqual(s.calls[0].result.facts, ["Preis 55 EUR"], "facts bleiben stehen");
  assert.ok("evidence" in s.calls[1].result, "laufender Call bleibt unberuehrt");

  const sZero = {
    calls: [{ id: "c_fresh", endedAt: daysAgo(1), result: { outcome: "x", evidence: ["z"] } }],
  };
  const purgedZero = purgeExpiredResultEvidence(sZero, 0);
  assert.equal(purgedZero, 1, "days=0 = Feature aus -> jedes beendete Zitat faellt sofort");
});

const AUFBEWAHRUNG_TAGE = 7;
const BEENDET_VOR_TAGEN_INNERHALB_DER_FRIST = 1;

test("AL-P11-8b: purgeExpiredResultEvidence laesst das Zitat eines Calls stehen, der vor 1 Tag endete, wenn es 7 Tage aufbewahrt wird", () => {
  const s = {
    calls: [
      {
        id: "c_recent",
        endedAt: daysAgo(BEENDET_VOR_TAGEN_INNERHALB_DER_FRIST),
        result: { outcome: "Termin fest.", evidence: ["woertliches Zitat"] },
      },
    ],
  };
  const purged = purgeExpiredResultEvidence(s, AUFBEWAHRUNG_TAGE);
  const [kuerzlichBeendet] = s.calls;
  assert.equal(purged, 0, "ein Zitat innerhalb der Aufbewahrungsfrist zaehlt nicht als entfernt");
  assert.deepEqual(
    kuerzlichBeendet.result.evidence,
    ["woertliches Zitat"],
    "das Zitat eines vor 1 Tag beendeten Calls bleibt bei 7 Tagen Aufbewahrung stehen",
  );
});

const ANRUFE_AUFBEWAHRUNG_TAGE = 30;

test("AL-P11-9b: pruneOldData behaelt einen Call, der vor 1 Tag endete, wenn Calls 30 Tage aufbewahrt werden", () => {
  const s = {
    calls: [
      {
        id: "c_recent_record",
        status: "completed",
        endedAt: daysAgo(BEENDET_VOR_TAGEN_INNERHALB_DER_FRIST),
        result: { outcome: "x" },
        diagnostic: false,
        transcript: [],
      },
    ],
    notifications: [],
    actionItems: [],
  };
  const removed = pruneOldData(s, {
    retentionDays: ANRUFE_AUFBEWAHRUNG_TAGE,
    diagnosticRetentionDays: AUFBEWAHRUNG_TAGE,
    evidenceRetentionDays: AUFBEWAHRUNG_TAGE,
  });
  assert.equal(removed.calls, 0, "ein Call innerhalb der Aufbewahrungsfrist zaehlt nicht als entfernt");
  assert.deepEqual(
    s.calls.map((call) => call.id),
    ["c_recent_record"],
    "der vor 1 Tag beendete Call bleibt bei 30 Tagen Aufbewahrung stehen",
  );
});

test("AL-P11-9: pruneOldData komponiert DREI Durchgaenge (resultEvidence-Zaehler), auch bei retentionDays=0", () => {
  const s = {
    calls: [
      {
        id: "c1",
        status: "completed",
        endedAt: daysAgo(10),
        result: { outcome: "x", evidence: ["z"] },
        diagnostic: false,
        transcript: [],
      },
    ],
    notifications: [],
    actionItems: [],
  };
  const removed = pruneOldData(s, { retentionDays: 0, diagnosticRetentionDays: 0, evidenceRetentionDays: 7 });
  assert.equal(removed.resultEvidence, 1, "die kuerzeste Frist wirkt unabhaengig von retentionDays=0");
  assert.equal(s.calls.length, 1, "der Call-Record selbst bleibt (retentionDays=0 = Retention aus)");
});

test("AL-P11-10a: Bestands-Call (aus seedCall, ohne result-Feld) migriert beim ersten load() auf result===null", async () => {
  const migrated = await store.leseCall("call_json_migration");
  assert.equal(migrated.result, null, "Bestands-Call ohne result-Feld migriert auf null");
});

test("AL-P11-10b: das bestaetigt geschriebene result steht danach in der Datenbank, nicht nur im Speicher", async () => {
  const migrated = await store.leseCall("call_json_migration");
  const result = {
    outcome: "Termin fest.",
    commitments: [],
    counterpartyCommitments: [],
    openPoints: [],
    nextStep: null,
    facts: [],
  };
  await store.recordCallAssessment("call_json_migration", { objectiveAchieved: migrated.objectiveAchieved, result });
  migrated.result = result;
  await store.drainFlushes();

  const onDisk = await leseBestand(await datenbank.clone());
  const onDiskCall = onDisk.calls.find((c) => c.id === "call_json_migration");
  assert.equal(onDiskCall.result.outcome, "Termin fest.", "result ist auf Platte persistiert");
});

test("AL-P11-11: pg-Durchstich - result ueberlebt die Re-Hydrierung UND einen zweiten Flush", async () => {
  const { makePgTestStore } = await import("../pg-helpers.js");
  const { store: pgStore, db } = await makePgTestStore();
  const call = pgStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await pgStore.persistCall(call.id);
  const result = { outcome: "Termin fest.", commitments: [], counterpartyCommitments: [], openPoints: [], nextStep: null, facts: [] };
  await pgStore.recordCallAssessment(call.id, { objectiveAchieved: null, result });
  await pgStore.save();

  const runner1 = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const { makePgStore } = await import("../../src/store/pg.js");
  const reopened1 = makePgStore(runner1);
  await reopened1.init();
  assert.equal((await reopened1.leseCall(call.id)).result.outcome, "Termin fest.", "result ueberlebt die erste Re-Hydrierung");

  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  await db.query("UPDATE call SET twilio_sid = $2 WHERE id = $1", [call.id, "CA-al-p11"]);
  await reopened1.save();

  const runner2 = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const reopened2 = makePgStore(runner2);
  await reopened2.init();
  assert.equal(
    (await reopened2.leseCall(call.id)).result.outcome,
    "Termin fest.",
    "result ueberlebt auch den zweiten Flush (ON CONFLICT DO UPDATE SET)",
  );
});

test("AL-P11-12: get_call_result structuredContent traegt die fuenf Karten-Felder, NICHT facts/evidence", async () => {
  const { registerTools } = await import("../../src/mcp/mcp-tools.js");
  const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");
  const RICH_TRANSCRIPT = {
    status: "completed",
    transcript: [{ role: "agent", text: "x" }],
    summary: "Termin vereinbart.",
    objectiveAchieved: true,
    result: {
      outcome: "Termin am Dienstag um 14 Uhr vereinbart.",
      commitments: ["Termin bestaetigt"],
      counterpartyCommitments: ["Ruft zurueck"],
      openPoints: ["Preis unklar"],
      nextStep: "Kalender eintragen",
      facts: ["Werkstatt oeffnet um 8 Uhr"],
      evidence: ["woertliches Zitat der Gegenstelle"],
    },
  };
  const gwServer = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(RICH_TRANSCRIPT));
  });
  await new Promise((r) => gwServer.listen(0, "127.0.0.1", r));
  const prevGatewayUrl = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${gwServer.address().port}`;
  try {
    const tools = new Map();
    const fakeServer = {
      tool(name, desc, _schema, handler) {
        tools.set(name, { handler });
      },
      registerTool(name, config, handler) {
        tools.set(name, { config, handler });
      },
      registerResource() {},
    };
    registerTools(fakeServer, mitTexterzeugung(undefined));
    const { handler } = tools.get("get_call_result");
    const result = await handler({ call_id: "call_1", language: "en" });

    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      "appointment",
      "call_id",
      "commitments",
      "counterparty_commitments",
      "failure_reason",
      "next_step",
      "next_steps",
      "objective",
      "objective_achieved",
      "open_points",
      "outcome",
      "result_pending",
      "result_reason",
      "result_state",
      "result_summary",
      "to",
    ]);
    assert.equal(result.structuredContent.outcome, "Termin am Dienstag um 14 Uhr vereinbart.");
    assert.equal(result.structuredContent.next_step, "Kalender eintragen");

    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes("woertliches Zitat der Gegenstelle"), "kein evidence-Leak");
    assert.ok(!serialized.includes("Werkstatt oeffnet um 8 Uhr"), "kein facts-Leak");
  } finally {
    if (prevGatewayUrl === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prevGatewayUrl;
    await new Promise((r) => gwServer.close(r));
  }
});

const ABGESCHNITTEN = '{"summary": "Der Anrufer wollte';

test("unlesbare Modellantwort: die Zusammenfassung scheitert, call.summary bleibt null und enthaelt nicht den Antworttext", async () => {
  mockDecision = ABGESCHNITTEN;
  const call = await store.leseCall(UNLESBAR_ANRUF);
  call.summary = null;
  await assert.rejects(summarizeCall(call), "eine unlesbare Antwort ist eine gescheiterte Zusammenfassung, damit der Minutenlauf sie nachholt");
  mockDecision = MOCK_DECISION_WITH_CARD;
  assert.equal((await store.leseCall(UNLESBAR_ANRUF)).summary, null);
});

test("unlesbare Modellantwort: die Zusammenfassung scheitert, am Anruf entsteht keine Aufgabe", async () => {
  mockDecision = ABGESCHNITTEN;
  const anfragenVorher = anfragenAnDenAnbieter;
  await assert.rejects(summarizeCall(await store.leseCall(UNLESBAR_ID)));
  mockDecision = MOCK_DECISION_WITH_CARD;
  assert.ok(anfragenAnDenAnbieter > anfragenVorher, "das Modell muss gefragt worden sein, sonst prueft der Test nichts");
  assert.deepEqual(await store.callActionItems(UNLESBAR_ID), []);
});

test("Modellantwort mit Text und Codezaun um das JSON: Zusammenfassung und Aufgabe werden trotzdem gespeichert", async () => {
  const antwort = JSON.stringify({ summary: "Umhuellt.", actionItems: ["Unterlagen mitbringen"] });
  mockDecision = `Hier ist die Auswertung:\n\`\`\`json\n${antwort}\n\`\`\`\nIch hoffe, das hilft.`;
  const call = await store.leseCall(UMHUELLT_ID);
  call.summary = null;
  await summarizeCall(call);
  mockDecision = MOCK_DECISION_WITH_CARD;
  assert.equal((await store.leseCall(UMHUELLT_ID)).summary, "Umhuellt.");
  assert.deepEqual((await store.callActionItems(UMHUELLT_ID)).map((aufgabe) => aufgabe.text), ["Unterlagen mitbringen"]);
});

test("leeres Transkript: keine Zusammenfassung und keine bezahlte Anfrage an den Anbieter", async () => {
  const call = await store.leseCall(CALL_ID);
  const anfragenVorher = anfragenAnDenAnbieter;
  assert.equal(await summarizeCall({ ...call, transcript: [] }), null);
  assert.equal(anfragenAnDenAnbieter, anfragenVorher);
});

test("unlesbare Modellantwort: die Zusammenfassung scheitert, ein Anbieter-Text bleibt unveraendert stehen", async () => {
  mockDecision = ABGESCHNITTEN;
  await store.setzeZusammenfassung(ANBIETER_TEXT_ANRUF, "Anbieter-Text");
  const call = await store.leseCall(ANBIETER_TEXT_ANRUF);
  await assert.rejects(summarizeCall(call), "die Kurzfassung des Anbieters macht eine unlesbare Antwort nicht zu einer fertigen Zusammenfassung");
  mockDecision = MOCK_DECISION_WITH_CARD;
  assert.equal((await store.leseCall(ANBIETER_TEXT_ANRUF)).summary, "Anbieter-Text");
});

test("unlesbare Modellantwort bei eingehendem Anruf: keine Zusammenfassung, keine Meldung mit dem Antworttext, MCP-Ergebnis ohne Antworttext", async () => {
  const { makeCallFinish } = await import("../../src/anrufe/eingang.ts");
  const { registerTools } = await import("../../src/mcp/mcp-tools.js");
  const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");
  mockDecision = ABGESCHNITTEN;
  const gemeldet = [];
  const finish = makeCallFinish({
    store: { ...store, addNotification: (eintrag) => gemeldet.push(eintrag) },
    config: configModule.config,
    metering: { recordVoiceMinuteMeter() {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async (...args) => gemeldet.push(args) }),
    summarizeCall,
    audit: () => {},
    mailer: { send: async (...args) => gemeldet.push(args) },
    metrics: { logCallCapacity() {} },
  });
  const call = await store.leseCall(INBOUND_ID);
  call.summary = null;
  call.status = "completed";
  call.endedAt = new Date().toISOString();
  await finish.finishCall(call);
  mockDecision = MOCK_DECISION_WITH_CARD;

  assert.equal((await store.leseCall(INBOUND_ID)).summary, null);
  assert.ok(!JSON.stringify(gemeldet).includes("Der Anrufer wollte"), JSON.stringify(gemeldet));

  const gwServer = http.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(await store.leseCall(INBOUND_ID)));
  });
  await new Promise((r) => gwServer.listen(0, "127.0.0.1", r));
  const prevGatewayUrl = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${gwServer.address().port}`;
  try {
    const tools = new Map();
    registerTools({ registerTool: (name, config, handler) => tools.set(name, { handler }), registerResource() {} }, mitTexterzeugung(undefined));
    for (const name of ["get_call_result", "get_call_status"]) {
      const antwort = await tools.get(name).handler({ call_id: INBOUND_ID, language: "en" });
      assert.ok(!JSON.stringify(antwort).includes("Der Anrufer wollte"), `${name}: ${JSON.stringify(antwort)}`);
    }
  } finally {
    if (prevGatewayUrl === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prevGatewayUrl;
    await new Promise((r) => gwServer.close(r));
  }
});

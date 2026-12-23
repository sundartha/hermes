import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";
const CALL_ID = "call_c1";
const ANRUF = {
  ziel: "call_c1_ziel",
  prompt: "call_c1_prompt",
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

const MOCK_DECISION = { summary: "Auftrag erfuellt.", actionItems: [], objective_achieved: true };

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
let systemPrompt, summarizeCall, store, LOCALES;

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
  await speicher.zustandNachladen();
  await speicher.leseCall(CALL_ID);
  store = speicher;
  ({ systemPrompt, summarizeCall } = await import("../../src/claude.js"));
  ({ LOCALES } = await import("../../src/i18n/locales.ts"));
}
await umgebungAufbauen();

after(async () => {
  await new Promise((r) => server.close(r));
});

test("systemPrompt outbound de fuehrt Auftrag-zuerst + hoeflichen Abschluss", async () => {
  const prompt = await systemPrompt(await store.leseCall(CALL_ID));
  assert.ok(prompt.includes("Erledige zuerst den AUFTRAG"), "Auftrag-zuerst fehlt");
  assert.ok(prompt.includes("schließe höflich ab"), "hoeflicher Abschluss fehlt");
  assert.ok(
    prompt.includes("Lass den Anruf nie an einem Nebenthema hängen, das du selbst eröffnet hast."),
    "Nebenthema-Fuehrung fehlt",
  );
});

test("systemPrompt outbound de lockert den Scope-Guard, behaelt aber die Wait-Sicherung", async () => {
  const prompt = await systemPrompt(await store.leseCall(CALL_ID));
  assert.ok(
    !prompt.includes("Sage nichts zu, was ausserhalb deines Auftrags liegt"),
    "harter Scope-Guard darf nicht mehr im Prompt stehen",
  );
  assert.ok(
    prompt.includes("Warte nach deinem Anliegen IMMER auf die Antwort des Angerufenen"),
    "Wait-for-answer-Sicherung muss erhalten bleiben",
  );
});

test("summarizeCall mappt objective_achieved trotz abgebrochenem Folge-Subdialog auf true", async () => {
  const call = await store.leseCall(ANRUF.ziel);
  await summarizeCall(call);
  assert.equal((await store.leseCall(ANRUF.ziel)).objectiveAchieved, true);
});

test("summarizeCall sendet den auftrags-gebundenen Summary-Prompt ans Modell", async () => {
  await summarizeCall(await store.leseCall(ANRUF.prompt));
  assert.ok(lastRequest.system.includes("AUSSCHLIESSLICH"), "Auftrags-Bindung fehlt im Prompt");
  assert.ok(lastRequest.system.includes("IRRELEVANT"), "Nebenthema-Regel fehlt im Prompt");
});

test("Cross-Locale: jede Sprache markiert Nebenthemen als irrelevant + behaelt die JSON-Keys", () => {
  for (const lang of ["de", "fr", "en"]) {
    const sys = LOCALES[lang].summarySystem(OWNER);
    assert.match(sys, /IRRELEVANT|SANS PERTINENCE/, `${lang}: Nebenthema-Marker fehlt`);
    for (const key of [
      '"summary"',
      '"actionItems"',
      '"objective_achieved"',
      '"outcome"',
      '"commitments"',
      '"counterparty_commitments"',
      '"open_points"',
      '"next_step"',
      '"facts"',
    ]) {
      assert.ok(sys.includes(key), `${lang}: JSON-Key ${key} fehlt`);
    }
  }
});

const NAECHSTE_SCHRITTE_PHRASEN = {
  de: [
    "next_steps",
    "hoechstens 3",
    "ausdruecklich belegt",
    "Erfinde nichts",
    "nichts in einen Kalender",
  ],
  en: [
    "next_steps",
    "at most 3",
    "explicitly supported",
    "Invent nothing",
    "not enter anything into a calendar",
  ],
  fr: [
    "next_steps",
    "au maximum 3",
    "expressément étayées",
    "N'invente rien",
    "n'inscrit rien dans un agenda",
  ],
};

for (const lang of ["de", "en", "fr"]) {
  test(`summarizeCall (${lang}) verlangt next_steps nur mit Beleg und ohne Kalendereintrag`, async () => {
    const call = await store.leseCall(ANRUF[lang]);
    call.language = lang;
    await summarizeCall(call);
    for (const phrase of NAECHSTE_SCHRITTE_PHRASEN[lang]) {
      assert.ok(lastRequest.system.includes(phrase), `${lang}: "${phrase}" fehlt im Prompt`);
    }
    assert.ok(lastRequest.system.includes('"type": "appointment"|"callback"|"task"|"other"'));
    assert.ok(lastRequest.system.includes(LOCALES[lang].summaryNextStepsClause));
    assert.ok(lastRequest.system.startsWith(LOCALES[lang].summarySystem(OWNER)));
  });
}

test("summarizeCall legt next_steps der Modell-Antwort strukturiert in die Ergebnis-Karte", async () => {
  const schritt = {
    type: "appointment",
    text: "Termin mit Dr. X, bitte in den Kalender eintragen",
    at: "2026-11-20T10:00",
  };
  Object.assign(MOCK_DECISION, { outcome: "Termin am 20.11. 10:00.", next_steps: [schritt] });
  const call = await store.leseCall(ANRUF.schritte);
  try {
    await summarizeCall(call);
  } finally {
    delete MOCK_DECISION.outcome;
    delete MOCK_DECISION.next_steps;
  }
  assert.deepEqual((await store.leseCall(ANRUF.schritte)).result.nextSteps, [schritt]);
});

test("summarizeCall ohne next_steps in der Modell-Antwort ergibt eine leere Liste", async () => {
  Object.assign(MOCK_DECISION, { outcome: "Auskunft erhalten." });
  const call = await store.leseCall(ANRUF.ohneSchritte);
  try {
    await summarizeCall(call);
  } finally {
    delete MOCK_DECISION.outcome;
  }
  assert.deepEqual((await store.leseCall(ANRUF.ohneSchritte)).result.nextSteps, []);
});

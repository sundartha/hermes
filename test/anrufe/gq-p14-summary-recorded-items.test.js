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
const FIRST = "Fahrzeugmodell an die Werkstatt mitteilen.";
const REPHRASED = "Werkstatt erneut kontaktieren, um den Inspektionstermin zu vereinbaren.";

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
let store, sprachdienste, LOCALES, SUPPORTED_LANGUAGES;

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
  seedCall({ id: "call_gqp14_items", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_empty", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_split", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_de", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_en", goal: GOAL, transcript: TRANSCRIPT, language: "en" }),
  seedCall({ id: "call_gqp14_fr", goal: GOAL, transcript: TRANSCRIPT, language: "fr" }),
  seedCall({ id: "call_gqp14_format", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_aufgaben", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_byte_de", goal: GOAL, transcript: TRANSCRIPT }),
  seedCall({ id: "call_gqp14_byte_en", goal: GOAL, transcript: TRANSCRIPT, language: "en" }),
  seedCall({ id: "call_gqp14_byte_fr", goal: GOAL, transcript: TRANSCRIPT, language: "fr" }),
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
store = await import("../../src/store.js");
sprachdienste = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste();
({ LOCALES, SUPPORTED_LANGUAGES } = await import("../../src/i18n/locales.ts"));

after(async () => {
  await new Promise((r) => server.close(r));
});

const userContent = () => lastRequest.messages[0].content;
const rec = (lang = "de") => LOCALES[lang].prompt.recorded;

test("GQ-P14-1: zwei notierte Nachrichten stehen wortgetreu im Zusammenfassungs-Prompt", async () => {
  const call = await store.leseCall("call_gqp14_items");
  await store.addActionItem(call.id, FIRST, "todo");
  await store.addActionItem(call.id, REPHRASED, "todo");

  await sprachdienste.summarizeCall(call);

  assert.ok(userContent().includes(rec().heading), "Ueberschrift fehlt im Zusammenfassungs-Prompt");
  assert.ok(userContent().includes(`- ${FIRST}`), "erste Notiz fehlt");
  assert.ok(userContent().includes(`- ${REPHRASED}`), "zweite Notiz fehlt");
});

test("GQ-P14-2: nichts notiert -> der Zusammenfassungs-Prompt ist byte-identisch zum Bestand", async () => {
  const call = await store.leseCall("call_gqp14_empty");
  const si = LOCALES.de.prompt.summaryInput;
  const convo = TRANSCRIPT.map(
    (t) => `${t.role === "agent" ? si.agentRole : si.callerRole}: ${t.text}`,
  ).join("\n");
  const anrufdatum = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" }).format(new Date(call.startedAt));
  const erwartet = `${si.directionLabel} ${call.direction}\n${si.goalLabel} ${GOAL}\n${si.callDateLabel} ${anrufdatum} (Europe/Berlin)\n\n${si.transcriptLabel}\n${convo}`;

  await sprachdienste.summarizeCall(call);

  assert.equal(userContent(), erwartet);
  assert.ok(!userContent().includes(rec().heading), "ohne Notizen darf kein Block auftauchen");
});

for (const lang of ["de", "en", "fr"]) {
  test(`GQ-P14-3 ${lang}: der Block rendert in der Sprache des Calls`, async () => {
    const call = await store.leseCall(`call_gqp14_${lang}`);
    await store.addActionItem(call.id, FIRST, "todo");

    await sprachdienste.summarizeCall(call);

    assert.ok(userContent().includes(rec(lang).heading), `${lang}: Ueberschrift fehlt`);
    assert.ok(
      userContent().includes(rec(lang).summaryGuardrail),
      `${lang}: summaryGuardrail fehlt`,
    );
  });
}

test("GQ-P14-4: die Zusammenfassung traegt den Nachbereitungs-Hinweis", async () => {
  const call = await store.leseCall("call_gqp14_split");
  await store.addActionItem(call.id, FIRST, "todo");

  await sprachdienste.summarizeCall(call);

  assert.ok(
    userContent().includes(rec().summaryGuardrail),
    "summaryGuardrail fehlt im Zusammenfassungs-Prompt",
  );
});

test("GQ-P14-5: jede Sprache traegt einen eigenen Nachbereitungs-Hinweis", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const r = LOCALES[language].prompt.recorded;
    assert.equal(typeof r.summaryGuardrail, "string", `${language}: summaryGuardrail fehlt`);
    assert.ok(r.summaryGuardrail.length > 0, `${language}: summaryGuardrail ist leer`);
    assert.match(r.summaryGuardrail, /actionItems/, `${language}: JSON-Key actionItems fehlt`);
  }
});

test("GQ-P14-6: die Zusammenfassung zeigt alle Notizen als Liste in Gespraechs-Reihenfolge", async () => {
  const call = await store.leseCall("call_gqp14_format");
  await store.addActionItem(call.id, FIRST, "todo");
  await store.addActionItem(call.id, REPHRASED, "todo");

  await sprachdienste.summarizeCall(call);

  const lines = `- ${FIRST}\n- ${REPHRASED}`;
  assert.ok(userContent().includes(lines), "Zeilenfolge fehlt im Zusammenfassungs-Prompt");
});

test("GQ-P14-7: die Aktionspunkte der Zusammenfassung werden als todo am Anruf angelegt, in Reihenfolge", async () => {
  const call = await store.leseCall("call_gqp14_aufgaben");
  MOCK.actionItems = ["Morgen zurueckrufen", "Angebot per Mail senden"];
  try {
    await sprachdienste.summarizeCall(call);
  } finally {
    MOCK.actionItems = [];
  }
  assert.deepEqual(
    (await store.callActionItems(call.id)).map((item) => [item.text, item.type, item.done]),
    [
      ["Morgen zurueckrufen", "todo", false],
      ["Angebot per Mail senden", "todo", false],
    ],
  );
});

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
  de: {
    ohne: [
      "Richtung: outbound",
      "Auftrag: Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Anrufdatum: Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSKRIPT:",
      "AGENT: Welches Fahrzeugmodell ist es denn?",
      "ANRUFER: Das muessten Sie mir sagen.",
    ].join("\n"),
    mit: [
      "Richtung: outbound",
      "Auftrag: Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Anrufdatum: Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSKRIPT:",
      "AGENT: Welches Fahrzeugmodell ist es denn?",
      "ANRUFER: Das muessten Sie mir sagen.",
      "",
      "SCHON NOTIERT (in diesem Gespräch, geht automatisch an deinen Auftraggeber):",
      "- Fahrzeugmodell an die Werkstatt mitteilen.",
      "- Werkstatt erneut kontaktieren, um den Inspektionstermin zu vereinbaren.",
      "Diese Einträge sind bereits gespeichert und erreichen deinen Auftraggeber. Nimm sie NICHT erneut in actionItems auf, auch nicht anders formuliert, zusammengefasst oder ergänzt. In actionItems gehört NUR ein WIRKLICH neuer Sachverhalt, der oben nicht steht; gibt es keinen, bleibt die Liste leer.",
    ].join("\n"),
  },
  en: {
    ohne: [
      "Direction: outbound",
      "Task: Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Call date: Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSCRIPT:",
      "AGENT: Welches Fahrzeugmodell ist es denn?",
      "CALLER: Das muessten Sie mir sagen.",
    ].join("\n"),
    mit: [
      "Direction: outbound",
      "Task: Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Call date: Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSCRIPT:",
      "AGENT: Welches Fahrzeugmodell ist es denn?",
      "CALLER: Das muessten Sie mir sagen.",
      "",
      "ALREADY RECORDED (in this call, goes to your principal automatically):",
      "- Fahrzeugmodell an die Werkstatt mitteilen.",
      "- Werkstatt erneut kontaktieren, um den Inspektionstermin zu vereinbaren.",
      "These entries are already recorded and reach your principal. Do NOT put them into actionItems again, not even reworded, condensed or expanded. Only a GENUINELY new matter that is not listed above belongs in actionItems; if there is none, leave the list empty.",
    ].join("\n"),
  },
  fr: {
    ohne: [
      "Sens : outbound",
      "Mission : Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Date de l'appel : Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSCRIPTION :",
      "ASSISTANT: Welches Fahrzeugmodell ist es denn?",
      "APPELANT: Das muessten Sie mir sagen.",
    ].join("\n"),
    mit: [
      "Sens : outbound",
      "Mission : Inspektionstermin fuer das Fahrzeug vereinbaren",
      "Date de l'appel : Tuesday, 10 March 2026 (Europe/Berlin)",
      "",
      "TRANSCRIPTION :",
      "ASSISTANT: Welches Fahrzeugmodell ist es denn?",
      "APPELANT: Das muessten Sie mir sagen.",
      "",
      "DÉJÀ CONSIGNÉ (dans cet appel, transmis automatiquement à ton donneur d'ordre) :",
      "- Fahrzeugmodell an die Werkstatt mitteilen.",
      "- Werkstatt erneut kontaktieren, um den Inspektionstermin zu vereinbaren.",
      "Ces entrées sont déjà consignées et parviennent à ton donneur d'ordre. Ne les reprends PAS dans actionItems, même reformulées, résumées ou complétées. Seule une demande VRAIMENT nouvelle qui ne figure pas ci-dessus a sa place dans actionItems ; s'il n'y en a aucune, laisse la liste vide.",
    ].join("\n"),
  },
};

for (const [lang, erwartet] of Object.entries(ZUSAMMENFASSUNGS_EINGABE)) {
  test(`GQ-P14-8 ${lang}: der Text an das Sprachmodell ist byte-gleich, ohne und mit notierten Nachrichten`, async () => {
    const ohne = await eingabeFuer(await store.leseCall(`call_gqp14_${lang}`), "2026-03-10T08:30:00Z", undefined);
    assert.equal(ohne, erwartet.ohne);

    const call = await store.leseCall(`call_gqp14_byte_${lang}`);
    await store.addActionItem(call.id, FIRST, "todo");
    await store.addActionItem(call.id, REPHRASED, "todo");
    await sprachdienste.summarizeCall({ ...call, startedAt: "2026-03-10T08:30:00Z" });
    assert.equal(userContent(), erwartet.mit);
  });
}

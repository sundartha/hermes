import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

function textOnly(text) {
  return {
    id: "msg_gqp8",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

let server;
let queue = [];
let bodies = [];
let db, store, defaults, claude, LOCALES, SUPPORTED_LANGUAGES;

async function vorbereiten() {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(queue.shift() || textOnly("UNGEWOLLTER-ZUSATZ-ROUNDTRIP")));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.ANTHROPIC_API_KEY = "test-gqp8-key";
  process.env.IN_CALL_CONSULT_ENABLED = "true";
  process.env.CONSULT_ENABLED = "true";
  process.env.ASSISTANT_CONTEXT_ENABLED = "true";
  await import("../../src/config.ts");
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  ({ speicher: store, db } = await oeffneFassadeAufPglite());
  await db.query("UPDATE tenant SET owner_name = $2 WHERE id = $1", [BOOTSTRAP_TENANT_ID, "Jonas Beispiel"]);
  defaults = await import("../../src/begriffe/rueckfrage.ts");
  claude = await import("../../src/claude.js");
  ({ LOCALES, SUPPORTED_LANGUAGES } = await import("../../src/i18n/locales.ts"));
}

await vorbereiten();

after(async () => {
  await new Promise((r) => server.close(r));
});

function callWithArrivedAnswer(consultOverrides = {}) {
  const call = store.createCall({ direction: "outbound", from: "+4930111222333", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID, language: "de" });
  call.answeredAt = new Date(Date.now() - 600_000).toISOString();
  call.consults = [
    {
      id: "c0",
      seq: 0,
      status: defaults.CONSULT_STATUS.ANSWERED,
      askedAt: new Date(Date.now() - 20_000).toISOString(),
      answeredAt: new Date(Date.now() - 4_000).toISOString(),
      answeredFacts: 1,
      held: true,
      pendingNoted: true,
      ...consultOverrides,
    },
  ];
  return call;
}

const ANNAHME_UND_RUECKFRAGEN_AUF_ZEILE_SQL = `UPDATE call SET answered_at = $2, consults = $3::jsonb WHERE id = $1`;

async function aufZeileGespeichert(call) {
  await store.persistCall(call.id);
  await store.drainFlushes();
  await db.query(ANNAHME_UND_RUECKFRAGEN_AUF_ZEILE_SQL, [call.id, call.answeredAt, JSON.stringify(call.consults)]);
  return call;
}

const arrivalMarker = () => LOCALES.de.prompt.turnControl.consultAnswered;

test("GQ-P8-1: eingetroffene Antwort -> advanceInCallConsult meldet ANSWERED (statt NONE)", async () => {
  const call = await aufZeileGespeichert(callWithArrivedAnswer());
  const wait = await store.advanceInCallConsult(call.id, {
    nowMs: Date.now(),
    waitMs: 1_000,
    openMs: 300_000,
  });
  assert.equal(wait, defaults.CONSULT_WAIT.ANSWERED);
  assert.equal((await store.leseCall(call.id)).consults[0].deliveredAt, undefined);
});

test("GQ-P8-2: bereits ausgelieferte Antwort meldet KEIN ANSWERED mehr", async () => {
  const call = await aufZeileGespeichert(callWithArrivedAnswer({ deliveredAt: new Date().toISOString() }));
  const wait = await store.advanceInCallConsult(call.id, {
    nowMs: Date.now(),
    waitMs: 1_000,
    openMs: 300_000,
  });
  assert.notEqual(wait, defaults.CONSULT_WAIT.ANSWERED);
});

test("GQ-P8-4: der Steuertext verbietet die drei live gemessenen Fehlreaktionen", () => {
  const marker = arrivalMarker();
  assert.match(marker, /HINTERGRUND/, "verweist auf den Ort der Antwort");
  assert.match(marker, /NICHT erneut nach/, "kein zweites Nachfragen");
  assert.match(marker, /KEINEN\s+Rückruf/, "kein angekuendigter Rueckruf");
  assert.match(marker, /KEINE Nachricht/, "kein take_message darueber");
});

test("GQ-P8-5: das Signal steht VOR pending/timeout - die Ankunft ist der staerkere Zustand", async () => {
  const call = callWithArrivedAnswer();
  call.consults.push({
    id: "c1",
    seq: 1,
    status: defaults.CONSULT_STATUS.OPEN,
    askedAt: new Date().toISOString(),
    held: true,
  });
  await aufZeileGespeichert(call);
  const wait = await store.advanceInCallConsult(call.id, {
    nowMs: Date.now(),
    waitMs: 1_000,
    openMs: 300_000,
  });
  assert.equal(wait, defaults.CONSULT_WAIT.ANSWERED);
});

test("GQ-P8-6: jede unterstuetzte Sprache traegt den Ankunfts-Steuertext", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const marker = LOCALES[language].prompt.turnControl.consultAnswered;
    assert.equal(typeof marker, "string", `${language}: consultAnswered fehlt`);
    assert.ok(marker.startsWith("["), `${language}: Steuertext muss eckig geklammert sein`);
    assert.ok(marker.endsWith("]"), `${language}: Steuertext muss eckig geklammert sein`);
  }
});

test("GQ-P9-1: der Systemprompt verbietet, die Gegenstelle nach Auftraggeber-Angaben zu fragen", async () => {
  const { systemPrompt } = claude;
  const call = callWithArrivedAnswer();
  const prompt = await systemPrompt(call);
  const owner = LOCALES.de.prompt.boundaries.noAskingCounterpartAboutOwner("Jonas Beispiel");

  assert.ok(prompt.includes("fragst du NIEMALS dein Gegenüber danach"), "Regel fehlt im Prompt");
  assert.match(owner, /NIEMALS dein Gegenüber/);
});

test("GQ-P9-2: die Regel steht in JEDEM Turn - sie haengt an keinem Flag und keinem Werkzeug", async () => {
  const withConsult = await claude.systemPrompt(callWithArrivedAnswer());
  const plain = await claude.systemPrompt(callWithArrivedAnswer({ status: "open", answeredAt: null }));
  for (const prompt of [withConsult, plain])
    assert.ok(prompt.includes("fragst du NIEMALS dein Gegenüber danach"));
});

test("GQ-P9-3: jede unterstuetzte Sprache traegt die Regel", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const rule = LOCALES[language].prompt.boundaries.noAskingCounterpartAboutOwner;
    assert.equal(typeof rule, "function", `${language}: noAskingCounterpartAboutOwner fehlt`);
    const rendered = rule("Jonas Beispiel");
    assert.ok(rendered.startsWith("-"), `${language}: Grenzen-Zeile beginnt mit Spiegelstrich`);
    assert.ok(rendered.includes("Jonas Beispiel"), `${language}: Auftraggeber-Name eingesetzt`);
  }
});

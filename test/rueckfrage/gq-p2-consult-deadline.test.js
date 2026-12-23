import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const QUESTION = "Darf ich den Termin auch auf Freitag legen?";
function message(content, stopReason) {
  return {
    id: "msg_gqp2",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}
const textOnly = (text) => message([{ type: "text", text }], "end_turn");
let server;
let queue = [];
let bodies = [];
let db, store, defaults, claude, inCall, delivery, config, LOCALES, SUPPORTED_LANGUAGES;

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
  process.env.ANTHROPIC_API_KEY = "test-gqp2-key";
  process.env.IN_CALL_CONSULT_ENABLED = "true";
  process.env.CONSULT_ENABLED = "true";
  process.env.ASSISTANT_CONTEXT_ENABLED = "true";
  ({ config } = await import("../../src/config.ts"));
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  ({ speicher: store, db } = await oeffneFassadeAufPglite());
  await db.query("UPDATE tenant SET owner_name = $2 WHERE id = $1", [BOOTSTRAP_TENANT_ID, "Jonas Beispiel"]);
  defaults = await import("../../src/begriffe/rueckfrage.ts");
  claude = await import("../../src/claude.js");
  inCall = await import("../../src/consult/in-call.ts");
  delivery = await import("../../src/consult/delivery.ts");
  ({ LOCALES, SUPPORTED_LANGUAGES } = await import("../../src/i18n/locales.ts"));
}

await vorbereiten();

after(async () => {
  await new Promise((r) => server.close(r));
});

function nextCall() {
  return store.createCall({ direction: "outbound", from: "+4930111222333", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID, language: "de" });
}

function inCallReadyCall() {
  const call = nextCall();
  call.answeredAt = new Date(Date.now() - 600_000).toISOString();
  return call;
}

const ANNAHME_UND_FRAGE_AUF_ZEILE_SQL = `UPDATE call SET answered_at = $2,
  consults = jsonb_set(consults, '{0,askedAt}', to_jsonb($3::text)) WHERE id = $1`;

async function rueckfrageGestellt(call, askedAt) {
  await store.emitConsult(call.id, [QUESTION]);
  await store.drainFlushes();
  const gelesen = await store.leseCall(call.id);
  const askedAtDerZeile = askedAt ?? gelesen.consults[0].askedAt;
  await db.query(ANNAHME_UND_FRAGE_AUF_ZEILE_SQL, [call.id, call.answeredAt ?? null, askedAtDerZeile]);
  return store.leseCall(call.id);
}

function endCall(call) {
  call.status = "completed";
  return call;
}

test("GQ-P2-1: eine Antwort nach ~10 s wird angenommen und landet im HINTERGRUND", async () => {
  const call = inCallReadyCall();
  const stored = await rueckfrageGestellt(call, new Date(Date.now() - 10_000).toISOString());
  const eventId = stored.consults[0].id;
  const { outcome, mergedFacts } = await inCall.acceptConsultAnswer(stored, {
    eventId,
    facts: ["Freitag passt auch"],
  });
  assert.equal(outcome, defaults.CONSULT_ANSWER.ACCEPTED);
  assert.ok(mergedFacts >= 1);
  assert.match(await claude.systemPrompt(await store.leseCall(call.id)), /Freitag passt auch/);

  const call2 = inCallReadyCall();
  const stored2 = await rueckfrageGestellt(call2, new Date(Date.now() - inCall.CONSULT_OPEN_MS - 1).toISOString());
  const eventId2 = stored2.consults[0].id;
  const before = JSON.stringify(stored2.context?.key_facts || []);
  const rejected = await inCall.acceptConsultAnswer(stored2, { eventId: eventId2, facts: ["Zu spaet"] });
  assert.equal(rejected.outcome, defaults.CONSULT_ANSWER.DEADLINE_PASSED);
  assert.equal(rejected.mergedFacts, 0);
  assert.equal(JSON.stringify((await store.leseCall(call2.id)).context?.key_facts || []), before);
  endCall(call);
  endCall(call2);
});

test("GQ-P2-2: nach Ablauf der Offen-Frist bleibt die Antwort draussen (fail-closed)", async () => {
  const call = inCallReadyCall();
  const stored = await rueckfrageGestellt(call, new Date(Date.now() - inCall.CONSULT_OPEN_MS - 1).toISOString());
  const res = await inCall.acceptConsultAnswer(stored, {
    eventId: stored.consults[0].id,
    facts: ["X"],
  });
  assert.equal(res.outcome, defaults.CONSULT_ANSWER.DEADLINE_PASSED);

  const call2 = inCallReadyCall();
  const stored2 = await rueckfrageGestellt(call2);
  const res2 = await store.answerConsult(stored2.id, {
    eventId: stored2.consults[0].id,
    facts: ["Y"],
    nowMs: Date.now(),
    openMs: undefined,
  });
  assert.equal(res2.outcome, defaults.CONSULT_ANSWER.DEADLINE_PASSED);

  const call3 = nextCall();
  const askedBeforePickup = new Date(Date.now() - 3_600_000).toISOString();
  call3.answeredAt = new Date().toISOString();
  const stored3 = await rueckfrageGestellt(call3, askedBeforePickup);
  const res3 = await store.answerConsult(stored3.id, {
    eventId: stored3.consults[0].id,
    facts: ["Ring-Time-Antwort"],
    nowMs: Date.now(),
    openMs: 1,
  });
  assert.equal(res3.outcome, defaults.CONSULT_ANSWER.ACCEPTED);
  endCall(call);
  endCall(call2);
  endCall(call3);
});

const FALSE_CAPABILITY_DENYLIST =
  /kein[e]? (Funktion|Möglichkeit)|not able to|no (function|way) to|aucune (fonction|possibilité)/i;

test("GQ-P2-4: kein Ueberbrueckungstext behauptet eine fehlende Faehigkeit", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const tc = LOCALES[lang].prompt.turnControl;
    assert.doesNotMatch(
      tc.consultPending,
      FALSE_CAPABILITY_DENYLIST,
      `${lang}: consultPending behauptet eine fehlende Faehigkeit`,
    );
    assert.doesNotMatch(
      tc.consultTimeout,
      FALSE_CAPABILITY_DENYLIST,
      `${lang}: consultTimeout behauptet eine fehlende Faehigkeit`,
    );
  }
  assert.match(
    "Ich habe leider keine Funktion, um das zu konsultieren.",
    FALSE_CAPABILITY_DENYLIST,
  );
});

test("GQ-P2-5: die Offen-Frist traegt zwei volle Poll-Zyklen", () => {
  assert.ok(
    config.tenancy.consultOpenMs >= 2 * delivery.CONSULT_POLL_HOLD_MS,
    "consultOpenMs deckt zwei Long-Poll-Zyklen nicht ab",
  );
  assert.ok(
    config.tenancy.consultOpenMs > inCall.CONSULT_WAIT_MS,
    "Offen-Frist muss laenger sein als die Warte-Frist",
  );
  assert.ok(!(inCall.CONSULT_WAIT_MS >= config.tenancy.consultOpenMs));
});


test("GQ-P2-6: eine gestellte Rueckfrage steht mit Wartezeit und Offen-Frist im Betreiberlog", async (t) => {
  const call = inCallReadyCall();
  call.answeredAt = new Date(Date.now() - 1000).toISOString();
  call.consultPolledAtMs = Date.now();
  const zeilen = [];
  t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
  const entscheid = await inCall.decideConsultRequest(call, [
    { name: defaults.GET_CONSULT_TOOL_NAME, input: { question: QUESTION } },
  ]);
  assert.equal(entscheid.accepted, true);
  assert.ok(
    zeilen.includes(
      `[consult] gestellt call=${call.id} warte_ms=${inCall.CONSULT_WAIT_MS} offen_ms=${inCall.CONSULT_OPEN_MS}`,
    ),
    zeilen.join("\n"),
  );
  endCall(call);
});

test("GQ-P2-7: ohne den Schalter fuer Rueckfragen im Gespraech gibt es weder Angebot noch Wartezustand", async () => {
  const call = inCallReadyCall();
  call.consultPolledAtMs = Date.now();
  const vorher = config.tenancy.inCallConsultEnabled;
  try {
    config.tenancy.inCallConsultEnabled = false;
    assert.equal(await inCall.consultAvailableFor(call), false);
    config.tenancy.inCallConsultEnabled = true;
    assert.equal(await inCall.consultAvailableFor(call), true);
    await rueckfrageGestellt(call);
    assert.notEqual(await inCall.advanceConsultWait(call), defaults.CONSULT_WAIT.NONE);
    config.tenancy.inCallConsultEnabled = false;
    assert.equal(await inCall.advanceConsultWait(call), defaults.CONSULT_WAIT.NONE);
  } finally {
    config.tenancy.inCallConsultEnabled = vorher;
    endCall(call);
  }
});

test("GQ-P2-8: ein Client, der nie gefragt hat, gilt nicht als pollend", () => {
  const call = inCallReadyCall();
  assert.equal(inCall.consultClientIsPolling(call), false);
  call.consultPolledAtMs = Date.now();
  assert.equal(inCall.consultClientIsPolling(call), true);
  endCall(call);
});

test("6579: nur ein laufender Anruf bekommt eine Rueckfrage im Gespraech angeboten", async () => {
  const call = inCallReadyCall();
  call.consultPolledAtMs = Date.now();
  assert.equal(await inCall.consultAvailableFor(call), true);
  call.status = "completed";
  assert.equal(await inCall.consultAvailableFor(call), false);
});

function pollendeCall(answeredVorMs) {
  const call = nextCall();
  call.answeredAt = new Date(Date.now() - answeredVorMs).toISOString();
  call.consultPolledAtMs = Date.now();
  return call;
}

const abgelehnt = () => {
  const { turnControl } = LOCALES.de.prompt;
  return { accepted: false, toolResult: turnControl.consultDeclined };
};

const gestellteRueckfragen = async (call) => ((await store.leseCall(call.id)).consults ?? []).length;

const FRAGE_AUFRUF = () => ({ name: defaults.GET_CONSULT_TOOL_NAME, input: { question: QUESTION } });

test("6585: ein einzelner Rueckfrage-Aufruf wird angenommen und mit dem Fuelltext der Anrufsprache beantwortet", async () => {
  const call = pollendeCall(1000);
  const entscheid = await inCall.decideConsultRequest(call, [FRAGE_AUFRUF()]);
  assert.deepEqual(entscheid, { accepted: true, speech: LOCALES.de.consultFillerSpeech });
  assert.equal(await gestellteRueckfragen(call), 1);
  endCall(call);
});

test("6585: zwei Werkzeugaufrufe gleichzeitig werden abgelehnt, ohne dass eine Rueckfrage entsteht", async () => {
  const call = pollendeCall(1000);
  const entscheid = await inCall.decideConsultRequest(call, [FRAGE_AUFRUF(), { name: "look_up", input: {} }]);
  assert.deepEqual(entscheid, abgelehnt());
  assert.equal(await gestellteRueckfragen(call), 0);
  endCall(call);
});

test("6585: eine Rueckfrage ausserhalb der Abrechnungsminute wird abgelehnt", async () => {
  const call = pollendeCall(60_000 - inCall.CONSULT_WAIT_MS / 2);
  const entscheid = await inCall.decideConsultRequest(call, [FRAGE_AUFRUF()]);
  assert.deepEqual(entscheid, abgelehnt());
  assert.equal(await gestellteRueckfragen(call), 0);
  endCall(call);
});

test("6585: ein Rueckfrage-Aufruf ohne verwertbare Frage wird abgelehnt, andere Werkzeuge bleiben unberuehrt", async () => {
  const call = pollendeCall(1000);
  const ohneFrage = await inCall.decideConsultRequest(call, [{ name: defaults.GET_CONSULT_TOOL_NAME, input: {} }]);
  assert.deepEqual(ohneFrage, abgelehnt());
  assert.equal(await inCall.decideConsultRequest(call, [{ name: "look_up", input: {} }]), null);
  endCall(call);
});

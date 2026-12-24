import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const HTTP_BAD_REQUEST = 400;
const JSON_HEADER = { "content-type": "application/json" };
const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const BOOTSTRAP_TENANT = "owner";
const TENANT_MIT_ZUSAMMENFASSUNG = "t_3491_mit";
const PROVIDER_SUMMARY = "The assistant asked about prices and ended the call.";
const MODEL_SUMMARY = "Preis fuer 5 l Olivenoel erfragt: 64,50 Euro.";
const OUTBOUND_EL = { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI };
const INBOUND_EL = {
  costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
  direction: "inbound",
  elBoundAt: new Date().toISOString(),
  elNachlaufStartedAt: new Date().toISOString(),
};
const GOAL = "Preis fuer 5 l Olivenoel erfragen";

const MODEL_ANSWERS = {
  "Preis genannt": { summary: MODEL_SUMMARY, actionItems: [], objective_achieved: true },
  Aufgelegt: { summary: "Gegenueber legte auf.", actionItems: [], objective_achieved: false },
  Verbindungstest: { summary: "Verbindungstest.", actionItems: [], objective_achieved: "unclear" },
};

const FAELLE = {
  preis: {
    lines: [
      ["agent", "Preis fuer 5 l Olivenoel?"],
      ["user", "Preis genannt: 64,50 Euro"],
    ],
    erfolg: "failure",
  },
  aufgelegt: {
    lines: [
      ["agent", "Hallo?"],
      ["user", "Aufgelegt"],
    ],
    erfolg: "success",
  },
  test: {
    lines: [
      ["agent", "Hallo"],
      ["user", "Verbindungstest"],
    ],
    erfolg: "failure",
  },
  aus: {
    lines: [
      ["agent", "Hallo"],
      ["user", "Preis genannt"],
    ],
    erfolg: "failure",
  },
  gescheitert: {
    lines: [
      ["agent", "Hallo"],
      ["user", "Preis genannt GESCHEITERT"],
    ],
    erfolg: "success",
    status: "failed",
  },
  eingehend: {
    lines: [
      ["agent", "Hallo"],
      ["user", "Preis genannt EINGEHEND MODELLFEHLER"],
    ],
    erfolg: "success",
    direction: "inbound",
  },
  fehler: {
    lines: [
      ["agent", "Hallo"],
      ["user", "Preis genannt MODELLFEHLER"],
    ],
    erfolg: "success",
  },
};

const conversationOf = (name) => ({
  conversation_id: `conv_${name}`,
  status: FAELLE[name].status ?? "done",
  transcript: FAELLE[name].lines.map(([role, message]) => ({ role, message })),
  analysis: { call_successful: FAELLE[name].erfolg, transcript_summary: PROVIDER_SUMMARY },
  metadata: {
    call_duration_secs: 30,
    phone_call: { direction: FAELLE[name].direction ?? "outbound", call_id: `otb_${name}` },
  },
});

const modelReply = (text) => ({
  id: "msg_3491",
  type: "message",
  role: "assistant",
  model: "claude-haiku-4-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 20, output_tokens: 30 },
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((bereit) => server.listen(0, "127.0.0.1", () => bereit(server)));
}

const OHNE_MELDUNG = ["call_3491_aus", "call_3491_gescheitert", "call_3491_eingehend", "call_3491_fehler"];

let model;
let elevenLabs;
let srv;
let stand;
let modelCallsOfOtherTenant = 0;
let modelCallsOfFailedCall = 0;
let modelCallsOfInboundCall = 0;

before(async (t) => {
  model = await listen((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (body.includes("Eva Beispiel")) modelCallsOfOtherTenant += 1;
      if (body.includes("EINGEHEND")) modelCallsOfInboundCall += 1;
      if (body.includes("GESCHEITERT")) modelCallsOfFailedCall += 1;
      if (body.includes("MODELLFEHLER")) {
        res.writeHead(HTTP_BAD_REQUEST, JSON_HEADER).end("{}");
        return;
      }
      res.setHeader("content-type", "application/json");
      const key = Object.keys(MODEL_ANSWERS).find((k) => body.includes(k));
      res.end(JSON.stringify(modelReply(JSON.stringify(MODEL_ANSWERS[key]))));
    });
  });
  elevenLabs = await listen((req, res) => {
    const name = req.url.slice(req.url.lastIndexOf("/") + 1).replace("conv_", "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(FAELLE[name] ? conversationOf(name) : {}));
  });
  const calls = Object.keys(FAELLE).map((n) =>
    seedCall({
      ...(n === "eingehend" ? INBOUND_EL : OUTBOUND_EL),
      id: `call_3491_${n}`,
      tenantId: n === "aus" ? BOOTSTRAP_TENANT : TENANT_MIT_ZUSAMMENFASSUNG,
      goal: GOAL,
      elevenlabsConversationId: `conv_${n}`,
      answeredAt: new Date().toISOString(),
      fristAbfrageAt: new Date().toISOString(),
    }),
  );
  srv = await starteHermesAufPglite({
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`,
      ANTHROPIC_API_KEY: "test-3491-key",
      ELEVENLABS_API_BASE: `http://127.0.0.1:${elevenLabs.address().port}`,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT, status: "active", ownerName: "Eva Beispiel" },
        { id: TENANT_MIT_ZUSAMMENFASSUNG, status: "active", ownerName: "Jonas Beispiel", ...kontingentSaat() },
      ],
      settings: { allowSummaries: false },
      calls,
    }),
  });
  stand = await srv.warteBis(t, async () => {
    const s = await srv.leseSpeicher();
    return (
      s.calls.every(
        (c) =>
          (c.billedAt && s.notifications.some((m) => m.callId === c.id)) ||
          (c.billedAt && OHNE_MELDUNG.includes(c.id)),
      ) && s
    );
  });
  await srv.warteBis(t, () => /^\[summary\] .*\n(.*\n)*\[summary\] /m.test(srv.stdout));
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv.stop();
  await new Promise((r) => model.close(r));
  await new Promise((r) => elevenLabs.close(r));
});

const callOf = (name) => stand.calls.find((c) => c.id === `call_3491_${name}`);

test("Preis erfragt und genannt, kein Termin, Anbieter meldet failure: Ziel erreicht und Ergebniskarte", () => {
  assert.equal(callOf("preis").objectiveAchieved, true);
  assert.equal(callOf("preis").summary, MODEL_SUMMARY);
});

test("Gegenueber legt auf, Anbieter meldet success: Ziel nicht erreicht", () => {
  assert.equal(callOf("aufgelegt").objectiveAchieved, false);
});

test("Verbindungstest ohne Ziel, Anbieter meldet failure: nie false", () => {
  assert.notEqual(callOf("test").objectiveAchieved, false);
});

test("Zusammenfassungen aus: kein Modellaufruf, failure allein erzeugt kein false, Anbieter-Text bleibt", () => {
  assert.equal(modelCallsOfOtherTenant, 0);
  assert.equal(callOf("aus").objectiveAchieved, "unclear");
  assert.equal(callOf("aus").summary, PROVIDER_SUMMARY);
});

test("Modell faellt aus: Anbieter-Text bleibt, Ziel unclear", () => {
  assert.equal(callOf("fehler").objectiveAchieved, "unclear");
  assert.equal(callOf("fehler").summary, PROVIDER_SUMMARY);
});

test("Modell faellt aus: keine Meldung gibt die vorlaeufige Kurzfassung des Anbieters als Zusammenfassung aus", () => {
  const meldungen = stand.notifications.filter((m) => m.callId === "call_3491_fehler");
  assert.equal(meldungen.some((m) => String(m.body).includes(PROVIDER_SUMMARY)), false);
});

test("Anruf nicht abgeschlossen: kein Modellaufruf fuer das Auftragsurteil", () => {
  assert.equal(callOf("gescheitert").status, "failed");
  assert.equal(modelCallsOfFailedCall, 0);
});

test("Eingehender Anruf: genau ein Modellaufruf fuer die Zusammenfassung", () => {
  assert.equal(modelCallsOfInboundCall, 1);
});

test("Modell faellt aus: das Betriebslog nennt den Fehler je ausgefallenem Urteil, ausgehend und eingehend", () => {
  const zeilen = srv.stdout.split("\n").filter((z) => z.startsWith("[summary] "));
  assert.equal(zeilen.length, 2, srv.stdout);
});

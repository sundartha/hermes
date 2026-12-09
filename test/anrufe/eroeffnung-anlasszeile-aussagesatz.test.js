import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  TELNYX_TEST_OWNER_NUMBER,
  TELNYX_TEST_PEER_NUMBER,
  seedState,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { beinLegtAuf, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { beginntBisAufErstenBuchstaben } from "../gemeinsam/erster-buchstabe.mjs";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const GOAL_AUSSAGE = "Termin zur Bremsenprüfung vereinbaren (ANLASS)";
const GOAL_FRAGE = "Hast du morgen um 15 Uhr Zeit für eine Runde Tennis?";

const FALLBACK = Object.freeze({
  de: "Ich rufe an, um ein kurzes Anliegen zu klären.",
  en: "I am calling to sort out a small matter with you.",
  fr: "J'appelle pour régler une petite demande.",
});
const GUT = Object.freeze({
  de: "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.",
  en: "I am calling to arrange a brake inspection appointment.",
  fr: "J'appelle pour prendre rendez-vous pour un contrôle des freins.",
});
function endJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function startAnbieterAttrappen(modellZeile) {
  const systeme = [];
  const llm = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const anfrage = JSON.parse(raw);
      const hatWerkzeug = (anfrage.tools ?? []).some((tool) => tool.name === "eroeffnungszeile");
      if (!hatWerkzeug) return endJson(res, HTTP_NOT_FOUND, { type: "error", error: { type: "not_found_error", message: "x" } });
      const system = Array.isArray(anfrage.system) ? anfrage.system.map((b) => b.text).join("\n") : anfrage.system;
      systeme.push(system);
      return endJson(res, HTTP_OK, {
        id: "msg_anlass",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5",
        content: [{ type: "tool_use", id: "tu_anlass", name: "eroeffnungszeile", input: { reason: modellZeile.wert } }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 60, output_tokens: 25 },
      });
    });
  });
  await new Promise((resolve) => llm.listen(0, "127.0.0.1", resolve));
  return {
    systeme,
    llmUrl: `http://127.0.0.1:${llm.address().port}`,
    close: () => new Promise((resolve) => llm.close(resolve)),
  };
}

const AUFLEGEN_WARTEZEIT_MS = 60_000;
const ANRUF_STATUS_SQL = "SELECT status FROM call WHERE id = $1";

async function legeAufBisBeendet(srv, callId) {
  await beinLegtAuf(srv, callId);
  const signal = AbortSignal.timeout(AUFLEGEN_WARTEZEIT_MS);
  const status = async () => {
    const { rows } = await srv.sql(ANRUF_STATUS_SQL, [callId]);
    assert.equal(rows.length, 1, `Anruf ${callId} steht in der Datenbank`);
    return rows[0].status;
  };
  while ((await status()) === "active") {
    signal.throwIfAborted();
    await new Promise(setImmediate);
  }
}

async function anlassHermes(t, { llmAn = true } = {}) {
  const zeile = { wert: "" };
  const attrappen = await startAnbieterAttrappen(zeile);
  let srv = null;
  t.after(async () => {
    await srv?.stop();
    await attrappen.close();
  });
  srv = await starteHermesAufPglite({
    env: {
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: String(llmAn),
      ANTHROPIC_BASE_URL: attrappen.llmUrl,
      ANTHROPIC_API_KEY: "test-anlass-key",
      LLM_BREAKER_THRESHOLD: "100",
    },
    seed: seedState({}),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  return async ({ goal, language, modellZeile }) => {
    zeile.wert = modellZeile;
    const bisher = attrappen.systeme.length;
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: goal, language }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    const { callId } = JSON.parse(antwort);
    const { dynamic_variables: variablen } = await initInhaltAufPglite(srv, { callId });
    await legeAufBisBeendet(srv, callId);
    return { openingLine: variablen.opening_line, systeme: attrappen.systeme.slice(bisher) };
  };
}

test("E4 Anlasszeile in Ich-Form aus dem Modell wird je Sprache übernommen", async (t) => {
  const anruf = await anlassHermes(t);
  for (const lang of Object.keys(GUT)) {
    const { openingLine } = await anruf({ goal: GOAL_AUSSAGE, language: lang, modellZeile: GUT[lang] });
    assert.ok(beginntBisAufErstenBuchstaben(openingLine, GUT[lang]), `Sprache ${lang}: ${openingLine}`);
  }
});

test("E4 Ich-Form einer fremden Sprache wird nicht übernommen", async (t) => {
  const anruf = await anlassHermes(t);
  const { openingLine } = await anruf({ goal: GOAL_FRAGE, language: "de", modellZeile: GUT.en });
  assert.ok(beginntBisAufErstenBuchstaben(openingLine, FALLBACK.de), openingLine);
});

test("E5 Auftrag, der selbst eine Frage ist, wird nicht Anlasszeile (ohne Modell: fester Rückfall)", async (t) => {
  const anruf = await anlassHermes(t, { llmAn: false });
  for (const lang of Object.keys(FALLBACK)) {
    const { openingLine } = await anruf({ goal: GOAL_FRAGE, language: lang, modellZeile: "" });
    assert.ok(beginntBisAufErstenBuchstaben(openingLine, FALLBACK[lang]), `Sprache ${lang}: ${openingLine}`);
    assert.ok(!openingLine.includes(GOAL_FRAGE), `Sprache ${lang}: ${openingLine}`);
  }
});

test("E4 Anweisung an das Modell verlangt einen Aussagesatz in Ich-Form statt einer Frage", async (t) => {
  const anruf = await anlassHermes(t);
  const { systeme } = await anruf({ goal: GOAL_AUSSAGE, language: "de", modellZeile: GUT.de });
  assert.equal(systeme.length, 1);
  assert.ok(systeme[0].includes("I am calling to"));
  assert.ok(systeme[0].includes("never a question"));
  assert.ok(!systeme[0].includes("already spoken right before your line"));
});

test("E4 fr: Anlasszeile mit typografischem Apostroph wird übernommen", async (t) => {
  const anruf = await anlassHermes(t);
  const zeile = "J’appelle pour prendre rendez-vous pour un contrôle des freins.";
  const { openingLine } = await anruf({ goal: GOAL_AUSSAGE, language: "fr", modellZeile: zeile });
  assert.ok(beginntBisAufErstenBuchstaben(openingLine, zeile), openingLine);
});

test("E4 de: Modellzeile mit hier ist, doppeltem Leerzeichen und Namen fällt auf den festen Rückfall", async (t) => {
  const anruf = await anlassHermes(t);
  const zeile = "Ich rufe an, um zu sagen, dass hier ist  Anna Müller dran.";
  const { openingLine } = await anruf({ goal: GOAL_AUSSAGE, language: "de", modellZeile: zeile });
  assert.ok(beginntBisAufErstenBuchstaben(openingLine, FALLBACK.de), openingLine);
  assert.ok(!openingLine.includes("Anna Müller"), openingLine);
});

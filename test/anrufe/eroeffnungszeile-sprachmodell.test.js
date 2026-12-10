import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufOhnePool } from "../gemeinsam/abruf-ohne-pool.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const HTTP_ERROR = 500;

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function starteMitGespeicherterSprache(optionen, sprache) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, sprache]);
    assert.equal(rows.length, 1, `Einstellung ${sprache} ist fuer ${BOOTSTRAP_TENANT_ID} gespeichert`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

let zielZaehler = 0;
const naechstesZiel = () => `+49151123${String(40000 + zielZaehler++)}`;

async function rufe(srv, koerper) {
  const res = await abrufOhnePool(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: naechstesZiel(), ...koerper }),
  });
  return { status: res.status, body: await res.json() };
}

const VORSPANN_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
};

async function mitVorspann({ sprache = "de", env = {} }, lauf) {
  const srv = await starteMitGespeicherterSprache({
    env: { ...VORSPANN_ENV, ...env },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  }, sprache);
  try {
    return await lauf({ srv });
  } finally {
    await srv.stop();
  }
}

async function vorspannInit(srv, koerper) {
  const antwort = await rufe(srv, koerper);
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  return initInhaltAufPglite(srv, { callId: antwort.body.callId });
}

async function einAnruf(optionen, koerper) {
  return mitVorspann(optionen, async ({ srv }) => ({ start: await vorspannInit(srv, koerper), call: (await srv.leseSpeicher()).calls.at(-1) }));
}

const variablenVon = (start) => start.dynamic_variables;

function starteAnthropic(zeile) {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      anfragen.push(JSON.parse(raw));
      const reason = zeile();
      if (reason === null) {
        res.writeHead(HTTP_ERROR, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "boom" } }));
      }
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_r5",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5",
          content: [{ type: "tool_use", id: "tu_r5", name: "eroeffnungszeile", input: { reason } }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 60, output_tokens: 25 },
        }),
      );
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        anfragen,
        close: () => new Promise((fertig) => server.close(fertig)),
      }),
    ),
  );
}

test("3395-R5: erzeugte Eroeffnungszeile - gueltige Ich-Form gewinnt, unpassende und LLM-Fehler fallen auf den Auftrag, Schalter aus fragt nicht", async () => {
  let zeile = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
  const llm = await starteAnthropic(() => zeile);
  const env = { ELEVENLABS_OPENING_LINE_LLM_ENABLED: "true", ANTHROPIC_BASE_URL: llm.url };
  const zeileVon = async (optionen) =>
    variablenVon((await einAnruf(optionen, { objective: "Zahnreinigung" })).start).opening_line;
  try {
    assert.equal(await zeileVon({ env }), "ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.");
    assert.equal(llm.anfragen.length, 1);
    const [erste] = llm.anfragen;
    assert.ok(!JSON.stringify(erste.system).includes("Zahnreinigung"));
    assert.ok(JSON.stringify(erste.messages).includes("AUFTRAG: Zahnreinigung"));
    zeile = "Wir rufen an, um einen Termin zu vereinbaren.";
    assert.equal(await zeileVon({ env }), "es geht um Folgendes: Zahnreinigung.", "unpassende Modellzeile nimmt den Auftrag");
    zeile = "Ich rufe an, um einen Termin zu vereinbaren. Danke!";
    assert.equal(await zeileVon({ env }), "es geht um Folgendes: Zahnreinigung.", "zwei Saetze nehmen den Auftrag");
    zeile = null;
    assert.equal(await zeileVon({ env }), "es geht um Folgendes: Zahnreinigung.");
    assert.equal(llm.anfragen.length, 4);
    assert.equal(await zeileVon({ env: { ...env, ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false" } }), "es geht um Folgendes: Zahnreinigung.");
    assert.equal(llm.anfragen.length, 4);
  } finally {
    await llm.close();
  }
});

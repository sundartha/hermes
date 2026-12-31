import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, mcpPost, readRpcMessage, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_BAD_REQUEST = 400;
const HOECHSTLAENGE = 200;
const EIGENE_NUMMER = "+491713920012";
const AUFTRAG = "Termin vereinbaren";
const KOPF_EIGENE_NUMMER = "Hey, hier ist Hermes, dein KI-Assistent.";
const SATZ = "Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren.";
const MODELL_SATZ = "Ich rufe an, um etwas ganz anderes zu besprechen.";
const MODELL_WERKZEUG = "eroeffnungszeile";

const satzMitLaenge = (laenge) => `${"Ich rufe an, um einen Termin zu vereinbaren".padEnd(laenge - 1, " bitte")}.`;
const SATZ_HOECHSTLAENGE = satzMitLaenge(HOECHSTLAENGE);
const SATZ_ZU_LANG = satzMitLaenge(HOECHSTLAENGE + 1);

const UNGUELTIGE_SAETZE = [
  ["ohne Satz", undefined],
  ["mit einem Satz mit Fragezeichen", "Hast du morgen um acht Zeit?"],
  ["mit einem Satz mit 201 Zeichen", SATZ_ZU_LANG],
  ["mit einem Satz mit eckiger Klammer auf", "Ich rufe an, um [Termin] zu vereinbaren."],
  ["mit einem Satz mit eckiger Klammer zu", "Ich rufe an, um einen Termin] zu vereinbaren."],
  ["mit einem Satz mit geschweifter Klammer auf", "Ich rufe an, um {Termin} zu vereinbaren."],
  ["mit einem Satz mit geschweifter Klammer zu", "Ich rufe an, um einen Termin} zu vereinbaren."],
];

function starteModellAttrappe() {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      anfragen.push(roh);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_7685",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5",
          content: [{ type: "tool_use", id: "tu_7685", name: MODELL_WERKZEUG, input: { reason: MODELL_SATZ } }],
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

let modell;
let srv;

before(async () => {
  modell = await starteModellAttrappe();
  srv = await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "true",
      ANTHROPIC_BASE_URL: modell.url,
    },
    seed: seedState({
      tenants: [
        {
          id: BOOTSTRAP_TENANT_ID,
          status: "active",
          ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
          firstName: OWNER_TEST_FIRST_NAME,
          privateNumber: EIGENE_NUMMER,
        },
      ],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
});

async function ausgehendeAnrufe() {
  const { calls } = await srv.leseSpeicher();
  return calls.filter(({ direction }) => direction === "outbound").map(({ id }) => id);
}

async function beende(callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
  await srv.sql("DELETE FROM leitungsplatz WHERE call_id = $1", [callId]);
}

const anrufKoerper = (satz) => ({ to: EIGENE_NUMMER, objective: AUFTRAG, language: "de", opening_sentence: satz });

async function perHttp(satz) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(anrufKoerper(satz)),
  });
  const text = await res.text();
  return { status: res.status, text, callId: res.status === HTTP_OK ? JSON.parse(text).callId : undefined };
}

async function perMcp(satz) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", anrufKoerper(satz))));
  const inhalt = rpc.result?.content ?? [];
  const text = rpc.error ? rpc.error.message : inhalt.map((teil) => teil.text).join("\n");
  const abgelehnt = Boolean(rpc.error) || rpc.result?.isError === true;
  return { abgelehnt, text, callId: rpc.result?.structuredContent?.call_id };
}

const modellAnfragenZurAnlasszeile = () => modell.anfragen.filter((roh) => roh.includes(MODELL_WERKZEUG));

async function vorspannText(callId) {
  const start = await initInhaltAufTestdatenbank(srv, { callId });
  return start.dynamic_variables.eroeffnung_gesagt;
}

test("Begrüßungssatz per POST /api/calls: der Vorspann an die eigene Nummer ist Kopf plus Satz des Aufrufers, ohne Modellaufruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anfragenVorher = modellAnfragenZurAnlasszeile().length;
  const antwort = await perHttp(SATZ);
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  t.after(() => beende(antwort.callId));
  assert.equal(
    await vorspannText(antwort.callId),
    `${KOPF_EIGENE_NUMMER} ${SATZ}`,
    "der Vorspann spricht genau den Satz des Aufrufers hinter dem Kopf",
  );
  assert.equal(
    modellAnfragenZurAnlasszeile().length,
    anfragenVorher,
    "für die Anlass-Zeile wird kein Sprachmodell gefragt, auch wenn der Schalter an ist",
  );
});

test("Begrüßungssatz per place_call (MCP): der Vorspann an die eigene Nummer ist Kopf plus Satz des Aufrufers, ohne Modellaufruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anfragenVorher = modellAnfragenZurAnlasszeile().length;
  const antwort = await perMcp(SATZ);
  assert.equal(antwort.abgelehnt, false, antwort.text);
  assert.ok(antwort.callId, `place_call liefert eine call_id: ${antwort.text}`);
  t.after(() => beende(antwort.callId));
  assert.equal(
    await vorspannText(antwort.callId),
    `${KOPF_EIGENE_NUMMER} ${SATZ}`,
    "der Vorspann spricht genau den Satz des Aufrufers hinter dem Kopf",
  );
  assert.equal(
    modellAnfragenZurAnlasszeile().length,
    anfragenVorher,
    "für die Anlass-Zeile wird kein Sprachmodell gefragt, auch wenn der Schalter an ist",
  );
});

test("Begrüßungssatz mit genau 200 Zeichen wird angenommen und unverändert gesprochen", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.equal(SATZ_HOECHSTLAENGE.length, HOECHSTLAENGE);
  const antwort = await perHttp(SATZ_HOECHSTLAENGE);
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  t.after(() => beende(antwort.callId));
  assert.equal(
    await vorspannText(antwort.callId),
    `${KOPF_EIGENE_NUMMER} ${SATZ_HOECHSTLAENGE}`,
    "ein Satz mit 200 Zeichen steht vollständig im Vorspann",
  );
});

test("Begrüßungssatz fehlt oder liegt außerhalb der Formgrenze: HTTP 400 mit Hinweis auf opening_sentence, MCP mit Eingabefehler, kein Anruf", { timeout: ZEITGRENZE_MS }, async () => {
  assert.equal(SATZ_ZU_LANG.length, HOECHSTLAENGE + 1);
  const vorher = await ausgehendeAnrufe();
  for (const [fall, satz] of UNGUELTIGE_SAETZE) {
    const perRoute = await perHttp(satz);
    assert.equal(perRoute.status, HTTP_BAD_REQUEST, `POST /api/calls lehnt den Anruf ${fall} ab: ${perRoute.text}`);
    assert.match(perRoute.text, /opening_sentence/, `die Meldung ${fall} nennt das Feld`);
    const perWerkzeug = await perMcp(satz);
    assert.equal(perWerkzeug.abgelehnt, true, `place_call lehnt den Anruf ${fall} ab: ${perWerkzeug.text}`);
    assert.match(perWerkzeug.text, /opening_sentence/, `der Eingabefehler ${fall} nennt das Feld`);
  }
  assert.deepEqual(await ausgehendeAnrufe(), vorher, "kein abgelehnter Aufruf legt einen Anruf an");
});

test("Sind Anrufe gesperrt und ist auch der Begrüßungssatz ungültig, erfährt der Aufrufer zuerst vom Satz und erst nach dessen Korrektur von der Sperre", { timeout: ZEITGRENZE_MS }, async () => {
  const gesperrt = await starteHermesAufTestdatenbank({ env: { OUTBOUND_FROZEN: "true" } });
  try {
    const rufeAn = async (satz) => {
      const res = await abrufMitFrist(`${gesperrt.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "+4915112345678", objective: AUFTRAG, opening_sentence: satz }),
      });
      return { status: res.status, grund: (await res.json()).error };
    };
    assert.deepEqual(await rufeAn("Hast du morgen um acht Zeit?"), { status: 400, grund: "invalid_opening_sentence" });
    assert.deepEqual(await rufeAn(SATZ), { status: 403, grund: "frozen" });
  } finally {
    await gesperrt.stop();
  }
});

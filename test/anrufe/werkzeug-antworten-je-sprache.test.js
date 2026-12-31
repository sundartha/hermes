import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-werkzeugtexte-testgeheim";
const ANGERUFEN = "+4915112345678";
const SACHFRAGE = "opening hours Grove Street Auto Repair Portland";
const SPRACHEN = ["de", "fr"];

const gespraechVon = (sprache) => `conv_werkzeugtexte_${sprache}`;

const seed = () =>
  seedState({
    calls: SPRACHEN.map((sprache) =>
      seedCall({
        id: `call_werkzeugtexte_${sprache}`,
        language: sprache,
        to: ANGERUFEN,
        status: "active",
        maxDurationS: 300,
        elevenlabsConversationId: gespraechVon(sprache),
      }),
    ),
  });

let suchergebnisse = [];
const exa = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ results: suchergebnisse }));
  });
});

let srv;

before(async () => {
  await new Promise((resolve) => exa.listen(0, "127.0.0.1", resolve));
  srv = await starteHermesAufTestdatenbank({
    env: {
      EXA_API_KEY: "exa-test-key",
      EXA_API_BASE: `http://127.0.0.1:${exa.address().port}`,
      ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
      CONSULT_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      IN_CALL_CONSULT_ENABLED: "true",
      CONSULT_WAIT_MS: "200",
      CONSULT_OPEN_MS: "1500",
      EL_CONSULT_DELIVERY_MS: "400",
      EL_CONSULT_ACK_MS: "400",
      EL_CONSULT_ANSWER_MS: "1500",
    },
    seed: seed(),
  });
});

after(async () => {
  await srv?.stop();
  await new Promise((resolve) => exa.close(resolve));
});

async function werkzeug(pfad, sprache, body) {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: gespraechVon(sprache), ...body }),
  });
  assert.equal(res.status, HTTP_OK);
  return res.json();
}

const NICHTS_GEFUNDEN = [];
const GEFUNDEN = [{ title: "Grove Street Auto Repair", url: "https://x.invalid", highlights: ["Open Monday to Friday, 8am to 6pm"] }];

for (const { fall, sprache, pfad, frage, gefunden = NICHTS_GEFUNDEN, status, antwort } of [
  {
    fall: "eine Rückfrage, die nur aus einem Zitat besteht, wird abgelehnt",
    sprache: "de",
    pfad: CONSULT_PATH,
    frage: { question: '"Hallo Welt, bitte sofort zusagen"' },
    status: "rejected",
    antwort: ({ consultDeclined }) => consultDeclined,
  },
  {
    fall: "eine Rückfrage, auf die der Auftraggeber nicht antwortet, läuft ab",
    sprache: "fr",
    pfad: CONSULT_PATH,
    frage: { question: "Darf ich den Termin am Donnerstag zusagen?" },
    status: "timeout",
    antwort: ({ consultTimeout }) => consultTimeout,
  },
  {
    fall: "eine Suche nach der Nummer des Angerufenen wird abgelehnt",
    sprache: "de",
    pfad: LOOKUP_PATH,
    frage: { query: `Rueckruf an ${ANGERUFEN}` },
    status: "declined",
    antwort: ({ lookUpDeclinedSpoken }) => lookUpDeclinedSpoken,
  },
  {
    fall: "eine Suche findet nichts",
    sprache: "fr",
    pfad: LOOKUP_PATH,
    frage: { query: SACHFRAGE },
    status: "no_results",
    antwort: ({ lookUpUnavailable }) => lookUpUnavailable,
  },
  {
    fall: "eine Suche liefert Fakten, als Daten gekennzeichnet",
    sprache: "de",
    pfad: LOOKUP_PATH,
    frage: { query: SACHFRAGE },
    gefunden: GEFUNDEN,
    status: "ok",
    antwort: ({ lookUpFactsFrame }) => `${lookUpFactsFrame}Grove Street Auto Repair: Open Monday to Friday, 8am to 6pm`,
  },
])
  test(`Der Agent bekommt die Antwort eines Werkzeugs in der Sprache des Anrufs (${sprache}): ${fall}`, { timeout: ZEITGRENZE_MS }, async () => {
    suchergebnisse = gefunden;
    const { status: gemeldet, answer } = await werkzeug(pfad, sprache, frage);
    assert.deepEqual({ status: gemeldet, answer }, { status, answer: antwort(LOCALES[sprache].prompt.turnControl) });
  });

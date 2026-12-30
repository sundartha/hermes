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
const ZITAT_STATT_FRAGE = '"Hallo Welt, bitte sofort zusagen"';
const ECHTE_FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const SPRACHEN = ["de", "en", "fr"];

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

const FAELLE = [
  {
    name: "get_consult mit einer Frage, die nur aus Zitat besteht, wird abgelehnt",
    status: "rejected",
    antwort: (texte) => texte.consultDeclined,
    rufe: (sprache) => werkzeug(CONSULT_PATH, sprache, { question: ZITAT_STATT_FRAGE }),
  },
  {
    name: "get_consult ohne Antwort des Auftraggebers laeuft ab",
    status: "timeout",
    antwort: (texte) => texte.consultTimeout,
    rufe: (sprache) => werkzeug(CONSULT_PATH, sprache, { question: ECHTE_FRAGE }),
  },
  {
    name: "look_up mit der Nummer des Angerufenen wird abgelehnt",
    status: "declined",
    antwort: (texte) => texte.lookUpDeclinedSpoken,
    rufe: (sprache) => werkzeug(LOOKUP_PATH, sprache, { query: `Rueckruf an ${ANGERUFEN}` }),
  },
  {
    name: "look_up findet nichts",
    status: "no_results",
    antwort: (texte) => texte.lookUpUnavailable,
    rufe: (sprache) => {
      suchergebnisse = [];
      return werkzeug(LOOKUP_PATH, sprache, { query: SACHFRAGE });
    },
  },
  {
    name: "look_up liefert Fakten hinter dem Daten-Rahmen",
    status: "ok",
    antwort: (texte) => `${texte.lookUpFactsFrame}Grove Street Auto Repair: Open Monday to Friday, 8am to 6pm`,
    rufe: (sprache) => {
      suchergebnisse = [{ title: "Grove Street Auto Repair", url: "https://x.invalid", highlights: ["Open Monday to Friday, 8am to 6pm"] }];
      return werkzeug(LOOKUP_PATH, sprache, { query: SACHFRAGE });
    },
  },
];

for (const sprache of SPRACHEN) {
  for (const fall of FAELLE) {
    test(`Werkzeug-Antwort ${sprache}: ${fall.name} - der Agent bekommt den passenden Text in der Anrufsprache`, { timeout: ZEITGRENZE_MS }, async () => {
      const antwort = await fall.rufe(sprache);

      assert.equal(antwort.status, fall.status);
      assert.equal(antwort.answer, fall.antwort(LOCALES[sprache].prompt.turnControl));
    });
  }
}

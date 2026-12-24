import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const MCP_ANRUF_NICHT_GEFUNDEN =
  "No call with this ID was found for your account. list_calls shows the recent calls.";
const MCP_ANTWORT_ABGELEHNT =
  "Answer rejected (format or length). The question stays open - please answer more briefly.";
const MCP_ANFRAGE_ABGELEHNT = "The request was rejected. Please check the input and try again.";
const KENNUNG = /^[a-z0-9_]+$/;
const MANDANT = "owner";
const ZIEL = "+4915112345678";
const KONSULT_ANRUF = "call_kennung";
const OBJECTIVE_HOECHSTLAENGE = 500;
const CONSTRAINTS_HOECHSTLAENGE = 2000;
const KEY_FACTS_HOECHSTZAHL = 10;
const KEY_FACTS_EINTRAG_HOECHSTLAENGE = 200;
const OPEN_QUESTIONS_EINTRAG_HOECHSTLAENGE = 300;
const ERLAUBT_AUSSERHALB_DES_AUFTRAGS = ["take_message", "decline", "accept_best"];
const AUFTRAG = "Termin vereinbaren";
const GUELTIGER_ANRUF = {
  to: ZIEL,
  objective: AUFTRAG,
  opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.`,
  language: "de",
};
const ENV = {
  ALLOWED_COUNTRY_CODES: "+49",
  ...vorspannMandantenUmgebung([MANDANT]),
  PRECALL_BRIEFING_ENABLED: "false",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
};
const lang = (zeichen) => "x".repeat(zeichen);
const liste = (anzahl) => Array.from({ length: anzahl }, (_, i) => `Fakt ${String(i)}`);

const ANRUFSTART_FAELLE = [
  {
    ausloeser: "objective eines mehr als die Höchstlänge",
    koerper: { objective: lang(OBJECTIVE_HOECHSTLAENGE + 1) },
    antwort: { error: "too_long", field: "objective", max: OBJECTIVE_HOECHSTLAENGE },
    mcpText: `objective is too long (max. ${String(OBJECTIVE_HOECHSTLAENGE)} characters)`,
  },
  {
    ausloeser: "constraints eines mehr als die Höchstlänge",
    koerper: { constraints: lang(CONSTRAINTS_HOECHSTLAENGE + 1) },
    antwort: { error: "too_long", field: "constraints", max: CONSTRAINTS_HOECHSTLAENGE },
    mcpText: `constraints is too long (max. ${String(CONSTRAINTS_HOECHSTLAENGE)} characters)`,
  },
  {
    ausloeser: "briefing ist eine Zahl",
    koerper: { briefing: 123 },
    antwort: { error: "not_a_string", field: "briefing" },
    mcpText: "briefing must be a string",
  },
  {
    ausloeser: "context ist kein Objekt",
    koerper: { context: "kein-objekt" },
    antwort: { error: "not_an_object", field: "context" },
    mcpText: "context must be an object",
  },
  {
    ausloeser: "mandate ist kein Objekt",
    koerper: { mandate: "kein-objekt" },
    antwort: { error: "not_an_object", field: "mandate" },
    mcpText: "mandate must be an object",
  },
  {
    ausloeser: "context.key_facts ist keine Liste",
    koerper: { context: { key_facts: "keine-liste" } },
    antwort: { error: "not_a_list", field: "context.key_facts" },
    mcpText: "context.key_facts must be a list",
  },
  {
    ausloeser: "context.key_facts hat einen Eintrag mehr als erlaubt",
    koerper: { context: { key_facts: liste(KEY_FACTS_HOECHSTZAHL + 1) } },
    antwort: { error: "too_many_entries", field: "context.key_facts", max: KEY_FACTS_HOECHSTZAHL },
    mcpText: `context.key_facts has too many entries (max. ${String(KEY_FACTS_HOECHSTZAHL)})`,
  },
  {
    ausloeser: "context.open_questions enthält eine Zahl",
    koerper: { context: { open_questions: [5] } },
    antwort: { error: "list_entry_not_a_string", field: "context.open_questions" },
    mcpText: "context.open_questions may only contain strings",
  },
  {
    ausloeser: "context.open_questions mit einem Eintrag über der Höchstlänge",
    koerper: { context: { open_questions: [lang(OPEN_QUESTIONS_EINTRAG_HOECHSTLAENGE + 1)] } },
    antwort: { error: "list_entry_too_long", field: "context.open_questions", max: OPEN_QUESTIONS_EINTRAG_HOECHSTLAENGE },
    mcpText: `context.open_questions: entry too long (max. ${String(OPEN_QUESTIONS_EINTRAG_HOECHSTLAENGE)} characters)`,
  },
  {
    ausloeser: "mandate.on_out_of_scope mit unbekanntem Wert",
    koerper: { mandate: { on_out_of_scope: "nope" } },
    antwort: { error: "not_allowed_value", field: "mandate.on_out_of_scope", allowed: ERLAUBT_AUSSERHALB_DES_AUFTRAGS },
    mcpText: `mandate.on_out_of_scope must be one of ${ERLAUBT_AUSSERHALB_DES_AUFTRAGS.join(", ")}`,
  },
  {
    ausloeser: "mandate.decide_freely ist eine Zahl",
    koerper: { mandate: { decide_freely: 5 } },
    antwort: { error: "not_a_string", field: "mandate.decide_freely" },
    mcpText: "mandate.decide_freely must be a string",
  },
  {
    ausloeser: "to fehlt",
    koerper: { to: undefined },
    antwort: { error: "to_and_objective_required" },
    mcpText: "to and objective are required",
  },
  {
    ausloeser: "objective fehlt",
    koerper: { objective: undefined },
    antwort: { error: "to_and_objective_required" },
    mcpText: "to and objective are required",
  },
  {
    ausloeser: "Zielnummer mit Null nach der Ländervorwahl",
    koerper: { to: "+4901737123456" },
    antwort: { error: "invalid_e164" },
    mcpText: "'to' must be E.164, e.g. +4917212345678",
  },
  {
    ausloeser: "Zielnummer mit Sonderzeichen",
    koerper: { to: `${ZIEL};id` },
    antwort: { error: "invalid_e164" },
    mcpText: "'to' must be E.164, e.g. +4917212345678",
  },
  {
    ausloeser: "Sprache ist kein Sprachcode",
    koerper: { language: "x9" },
    antwort: { error: "invalid_language", code: "invalid_language" },
    mcpText: "language must be an ISO language code such as de, es or pt-br",
  },
  {
    ausloeser: "Begrüßungssatz mit Fragezeichen",
    koerper: { opening_sentence: "Wer ist am Apparat?" },
    antwort: { error: "invalid_opening_sentence" },
    mcpText: "opening_sentence is invalid: at most 200 characters, no question mark, no square or curly brackets",
  },
];

const RUECKFRAGE_FAELLE = [
  {
    ausloeser: "answers ist keine Liste",
    answers: "keine-liste",
    antwort: { error: "not_a_list", field: "context.key_facts" },
  },
  {
    ausloeser: "answers enthält eine Zahl",
    answers: [123],
    antwort: { error: "list_entry_not_a_string", field: "context.key_facts" },
  },
  {
    ausloeser: "answers hat einen Eintrag mehr als erlaubt",
    answers: liste(KEY_FACTS_HOECHSTZAHL + 1),
    antwort: { error: "too_many_entries", field: "context.key_facts", max: KEY_FACTS_HOECHSTZAHL },
  },
  {
    ausloeser: "answers mit einem Eintrag über der Höchstlänge",
    answers: [lang(KEY_FACTS_EINTRAG_HOECHSTLAENGE + 1)],
    antwort: { error: "list_entry_too_long", field: "context.key_facts", max: KEY_FACTS_EINTRAG_HOECHSTLAENGE },
  },
];

let srv;

before(async () => {
  const beendet = seedCall({ id: KONSULT_ANRUF, status: "completed", endedAt: "2026-12-01T10:00:00.000Z" });
  srv = await starteHermesAufPglite({
    env: ENV,
    seed: seedState({ calls: [beendet], profiles: { [MANDANT]: { allowConsult: true } } }),
  });
});

after(async () => {
  await srv.stop();
});

function werkzeuge() {
  const handlers = new Map();
  registerTools(
    {
      registerTool(name, _config, handler) {
        handlers.set(name, handler);
      },
      registerResource() {},
    },
    mitTexterzeugung({ identity: null, scopedTenant: null, consultAllowed: true, language: "de" }),
  );
  return handlers;
}

async function mitGateway(url, lauf) {
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = url;
  try {
    return await lauf(werkzeuge());
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
  }
}

async function postJson(pfad, koerper) {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(koerper),
  });
  return { status: res.status, body: await res.json() };
}

function mcpTextOf(ergebnis) {
  return ergebnis.content.map((teil) => teil.text).join("\n");
}

test("POST /api/calls: jeder Eingabefehler antwortet 400 mit Kennung, Feld und Grenze statt eines Satzes", async () => {
  for (const fall of ANRUFSTART_FAELLE) {
    const antwort = await postJson("/api/calls", { ...GUELTIGER_ANRUF, ...fall.koerper });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, `${fall.ausloeser}: ${JSON.stringify(antwort.body)}`);
    assert.deepEqual(antwort.body, fall.antwort, `${fall.ausloeser}: error ist die Kennung ${fall.antwort.error}, Einzelheiten stehen in eigenen Feldern`);
    assert.match(antwort.body.error, KENNUNG, `${fall.ausloeser}: error ist eine Kennung`);
  }
});

test("place_call (MCP): jeder Eingabefehler zeigt den englischen Satz aus der MCP-Tabelle, nie die rohe Kennung", async () => {
  await mitGateway(srv.localUrl, async (handlers) => {
    for (const fall of ANRUFSTART_FAELLE) {
      const ergebnis = await handlers.get("place_call")({ ...GUELTIGER_ANRUF, ...fall.koerper });
      const text = mcpTextOf(ergebnis);
      assert.equal(ergebnis.isError, true, `${fall.ausloeser}: ${text}`);
      assert.equal(text, fall.mcpText, `${fall.ausloeser}: MCP zeigt den englischen Satz zu ${fall.antwort.error}`);
      assert.doesNotMatch(text, KENNUNG, `${fall.ausloeser}: MCP zeigt keine rohe Kennung`);
    }
  });
});

test("POST /api/calls/:id/consult/answer: ungültige answers antworten 400 mit Kennung und Feld context.key_facts", async () => {
  for (const fall of RUECKFRAGE_FAELLE) {
    const antwort = await postJson(`/api/calls/${KONSULT_ANRUF}/consult/answer`, { event_id: "c0", answers: fall.answers });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, `${fall.ausloeser}: ${JSON.stringify(antwort.body)}`);
    assert.deepEqual(antwort.body, fall.antwort, `${fall.ausloeser}: error ist die Kennung ${fall.antwort.error}, Einzelheiten stehen in eigenen Feldern`);
  }
});

test("answer_consult (MCP): ungültige answers zeigen den englischen Ablehnungstext wie heute, nie eine Kennung", async () => {
  await mitGateway(srv.localUrl, async (handlers) => {
    for (const fall of RUECKFRAGE_FAELLE) {
      const ergebnis = await handlers.get("answer_consult")({ call_id: KONSULT_ANRUF, event_id: "c0", answers: fall.answers });
      const text = mcpTextOf(ergebnis);
      assert.equal(text, MCP_ANTWORT_ABGELEHNT, `${fall.ausloeser}: ${text}`);
      assert.equal(ergebnis.structuredContent.accepted, false, fall.ausloeser);
    }
  });
});

async function mitAntwortendemGateway(koerper, lauf, status = HTTP_BAD_REQUEST) {
  const gateway = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(koerper));
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  try {
    return await mitGateway(`http://127.0.0.1:${String(gateway.address().port)}`, lauf);
  } finally {
    await new Promise((resolve) => gateway.close(resolve));
  }
}

test("place_call (MCP): eine 400-Kennung ohne Eintrag in der Tabelle zeigt den Text von request_rejected", async () => {
  await mitAntwortendemGateway({ error: "voellig_neue_kennung", field: "objective" }, async (handlers) => {
    const ergebnis = await handlers.get("place_call")(GUELTIGER_ANRUF);
    assert.equal(ergebnis.isError, true);
    assert.equal(
      mcpTextOf(ergebnis),
      MCP_ANFRAGE_ABGELEHNT,
      "eine unbekannte Kennung erscheint nie roh, sondern als allgemeine Ablehnung",
    );
  });
});

test("place_call (MCP): ein 400 mit einem Satz in error zeigt den Text von request_rejected, nie den Satz", async () => {
  const satz = "Dieser Hinweis kommt von einer Route, die noch nicht umgestellt ist.";
  await mitAntwortendemGateway({ error: satz }, async (handlers) => {
    const ergebnis = await handlers.get("place_call")(GUELTIGER_ANRUF);
    assert.equal(ergebnis.isError, true);
    assert.equal(mcpTextOf(ergebnis), MCP_ANFRAGE_ABGELEHNT, "MCP reicht keinen 400-Text mehr wörtlich durch");
  });
});

test("place_call (MCP): ein 400 mit einem Satz ohne Schlusspunkt, der auf Kleinbuchstaben endet, zeigt den Text von request_rejected", async () => {
  const satz = "Bitte die Rufnummer pruefen";
  await mitAntwortendemGateway({ error: satz }, async (handlers) => {
    const ergebnis = await handlers.get("place_call")(GUELTIGER_ANRUF);
    assert.equal(ergebnis.isError, true);
    assert.equal(mcpTextOf(ergebnis), MCP_ANFRAGE_ABGELEHNT, "ein Satz mit Leerzeichen erscheint nie wörtlich in MCP");
  });
});

test("place_call (MCP): ein 404 mit der Kennung not_found zeigt den 404-Text, nie die Kennung oder request_rejected", async () => {
  await mitAntwortendemGateway(
    { error: "not_found" },
    async (handlers) => {
      const ergebnis = await handlers.get("place_call")(GUELTIGER_ANRUF);
      assert.equal(ergebnis.isError, true);
      assert.equal(mcpTextOf(ergebnis), MCP_ANRUF_NICHT_GEFUNDEN, "ein 404 ohne reason zeigt den Text zu not_found");
    },
    HTTP_NOT_FOUND,
  );
});

test("place_call (MCP): ein 404 mit einem Satz in error zeigt den 404-Text statt des Satzes", async () => {
  await mitAntwortendemGateway(
    { error: "Diesen Anruf gibt es nicht." },
    async (handlers) => {
      const ergebnis = await handlers.get("place_call")(GUELTIGER_ANRUF);
      assert.equal(ergebnis.isError, true);
      assert.equal(mcpTextOf(ergebnis), MCP_ANRUF_NICHT_GEFUNDEN, "nur ein 400 liest error als Eingabehinweis");
    },
    HTTP_NOT_FOUND,
  );
});

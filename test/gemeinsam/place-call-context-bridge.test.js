import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mcpPost, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const PLACE_CALL_INPUT = Object.freeze({
  to: "+4915112345678",
  objective: "I would like to book a men's haircut for Max on Saturday morning.",
  opening_sentence: "I would like to book a men's haircut for Max on Saturday morning.",
  language: "de",
});
const OFFENE_FRAGEN = Object.freeze(["Welche Uhrzeit passt genau?", "Darf es auch Freitag sein?"]);
const KEY_FACTS = Object.freeze(["Stammkunde seit drei Jahren"]);
const CONTEXT_MIT_FRAGEN = Object.freeze({ key_facts: KEY_FACTS, open_questions: OFFENE_FRAGEN });

const CALL_ZIEL = "+4915112345678";
const HTTP_UNAUTHORIZED = 401;
const E2E_ENV = Object.freeze({
  ASSISTANT_CONTEXT_ENABLED: "true",
  FAKE_ORIGINATE: "true",
  ALLOWED_COUNTRY_CODES: "*",
});

test("AL-P9-11: ueber die MCP-Route uebergebene open_questions stehen am Call-Datensatz", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: E2E_ENV });
  try {
    const placeCallArgs = { ...PLACE_CALL_INPUT, to: CALL_ZIEL, context: CONTEXT_MIT_FRAGEN };
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", placeCallArgs));
    assert.notEqual(res.status, HTTP_UNAUTHORIZED, "Vorbedingung: die MCP-Route nimmt den Aufruf an");
    const antwort = await res.text();

    const call = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.to === CALL_ZIEL);
    assert.ok(call, `Vorbedingung: kein Call-Datensatz angelegt - Antwort: ${antwort}`);
    assert.deepEqual(
      call.context?.key_facts,
      KEY_FACTS,
      "Positiv-Kontrolle: ein deklariertes Geschwisterfeld erreicht den Record ueber genau diesen Weg",
    );
    assert.deepEqual(
      call.context?.open_questions,
      OFFENE_FRAGEN,
      "die offenen Fragen erreichen den Call-Datensatz nicht - emitOpeningConsult liest ein leeres Feld und legt keinen Consult an, der Anruf laeuft ohne die Antworten, die er gebraucht haette",
    );
  } finally {
    await srv.stop();
  }
});

const HTTP_OK = 200;
const JSON_EINRUECKUNG = 2;
const GATEWAY_CALL_ID = "call_gateway_a9";
const GESTARTET = Object.freeze({ callId: GATEWAY_CALL_ID, minutenfaktor: 1, hoechstminuten: 30 });

async function mitGateway(antworten, lauf) {
  const anfragen = [];
  const gateway = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => {
      roh += stueck;
    });
    req.on("end", () => {
      const anfrage = { methode: req.method, pfad: req.url, body: roh ? JSON.parse(roh) : null };
      anfragen.push(anfrage);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify(antworten.anruf ?? {}));
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  try {
    return await lauf(anfragen);
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => gateway.close(resolve));
  }
}

const werkzeugHandler = (optionen) => captureToolHandlers(mitTexterzeugung({ language: "de", ...optionen }));

const anrufStarts = (anfragen) =>
  anfragen.filter((anfrage) => anfrage.methode === "POST" && anfrage.pfad === "/api/calls");

const startText = (callId, { faktor = 1, hoechstminuten = 30 } = {}) =>
  JSON.stringify(
    { call_id: callId, status: "dialing", plan_minutes_per_call_minute: faktor, max_call_minutes: hoechstminuten },
    null,
    JSON_EINRUECKUNG,
  );

test("a9-02: place_call schickt alle Argumente an den Anrufstart und holt keine Bestaetigung", async () => {
  await mitGateway({ anruf: GESTARTET }, async (anfragen) => {
    const args = { ...PLACE_CALL_INPUT, context: CONTEXT_MIT_FRAGEN };
    const ergebnis = await werkzeugHandler({}).get("place_call")(args);
    assert.notEqual(ergebnis.isError, true, "Vorbedingung: der Anruf startet");
    assert.deepEqual(anrufStarts(anfragen)[0]?.body, args, "der Anruf traegt genau die Argumente");
    assert.equal(anfragen.length, 1, "Positiv-Kontrolle: genau ein Gateway-Aufruf");
    assert.equal(anfragen[0].pfad, "/api/calls", "kein Weg ueber die Bestaetigungs-Route");
  });
});

test("a9-03: place_call-Text ist ohne Hinweise genau die Startzeile", async () => {
  await mitGateway({ anruf: GESTARTET }, async () => {
    const ergebnis = await werkzeugHandler({}).get("place_call")({ ...PLACE_CALL_INPUT });
    assert.equal(ergebnis.content[0].text, startText(GATEWAY_CALL_ID));
    assert.equal(ergebnis.structuredContent.deduplicated, false);
  });
});

test("a9-04: place_call haengt die Hinweise je auf einer eigenen Zeile hinter die Startzeile", async () => {
  await mitGateway({ anruf: { ...GESTARTET, deduplicated: true } }, async () => {
    const ergebnis = await werkzeugHandler({ consultAllowed: true }).get("place_call")({
      ...PLACE_CALL_INPUT,
    });
    const text = ergebnis.content[0].text;
    const start = startText(GATEWAY_CALL_ID);
    assert.ok(text.startsWith(`${start}\n`), `Startzeile, dann Zeilenumbruch - Text: ${text}`);
    const hinweise = text.slice(start.length + 1).split("\n");
    assert.equal(hinweise.length, 2, "ein Hinweis fuer den laufenden Anruf, einer fuer die Rueckfragen");
    for (const hinweis of hinweise) assert.ok(hinweis.length > 0, "kein leerer Hinweis");
    assert.equal(ergebnis.structuredContent.deduplicated, true);
  });
});

for (const { fehlt, anruf, faktor, hoechstminuten } of [
  { fehlt: "die Höchstdauer", anruf: { callId: GATEWAY_CALL_ID, minutenfaktor: 3 }, faktor: 3, hoechstminuten: null },
  { fehlt: "der Faktor", anruf: { callId: GATEWAY_CALL_ID, hoechstminuten: 10 }, faktor: null, hoechstminuten: 10 },
])
  test(`Fehlt in der Antwort auf den Anrufstart ${fehlt}, meldet place_call den laufenden Anruf trotzdem, mit null statt der Zahl und ohne Satz zum Verbrauch`, async () => {
    await mitGateway({ anruf }, async () => {
      const ergebnis = await werkzeugHandler({}).get("place_call")({ ...PLACE_CALL_INPUT });
      const { plan_minutes_per_call_minute, max_call_minutes } = ergebnis.structuredContent;
      assert.deepEqual({ plan_minutes_per_call_minute, max_call_minutes }, { plan_minutes_per_call_minute: faktor, max_call_minutes: hoechstminuten });
      assert.equal(ergebnis.content[0].text, startText(GATEWAY_CALL_ID, { faktor, hoechstminuten }));
    });
  });

import assert from "node:assert/strict";

import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { ungueltigesWerkzeugschema, uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { ergebnisFelder } from "./ergebnis-ueber-werkzeuge.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_UNGUELTIG = 400;
const ZIELSPRACHE = /BCP-47 code "([^"]+)"/;

const ZUSAMMENFASSUNG = "The dental office moved the appointment to Thursday.";
export const ZUSAGE = "The office will hold the slot at ten.";
const SCHRITT_KUNDE = "Confirm the new appointment.";
const SCHRITT_PRAXIS = "Send a reminder by email.";
export const VIER_TEXTE = [ZUSAMMENFASSUNG, ZUSAGE, SCHRITT_KUNDE, SCHRITT_PRAXIS];

export const DEUTSCH = Object.freeze({
  [ZUSAMMENFASSUNG]: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
  [ZUSAGE]: "Die Praxis hält den Platz um zehn Uhr frei.",
  [SCHRITT_KUNDE]: "Den neuen Termin bestätigen.",
  [SCHRITT_PRAXIS]: "Eine Erinnerung per E-Mail schicken.",
});

const ENGLISCH = Object.freeze(Object.fromEntries(Object.entries(DEUTSCH).map(([englisch, deutsch]) => [deutsch, englisch])));

export const WOERTERBUCH = Object.freeze({ de: DEUTSCH, en: ENGLISCH });

const ERGEBNISTEXTE = new Set(Object.entries(DEUTSCH).flat());

export const ERGEBNIS_ENGLISCH = Object.freeze({
  result_summary: "The dental office moved the appointment to Thursday.",
  result_pending: false,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "The office will hold the slot at ten." },
  next_steps: [
    { who: "customer", what: "Confirm the new appointment.", until: "2026-12-28" },
    { who: "counterparty", what: "Send a reminder by email.", until: null },
  ],
  no_next_steps: false,
});

export const ERGEBNIS_DEUTSCH = Object.freeze({
  result_summary: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
  result_pending: false,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "Die Praxis hält den Platz um zehn Uhr frei." },
  next_steps: [
    { who: "customer", what: "Den neuen Termin bestätigen.", until: "2026-12-28" },
    { who: "counterparty", what: "Eine Erinnerung per E-Mail schicken.", until: null },
  ],
  no_next_steps: false,
});

export const eingehenderAnruf = (id, { zusage = ZUSAGE, schritt = SCHRITT_KUNDE, ...felder } = {}) =>
  seedCall({
    id,
    direction: "inbound",
    language: "en",
    status: "completed",
    startedAt: "2026-12-24T09:00:00.000Z",
    answeredAt: "2026-12-24T09:00:00.000Z",
    endedAt: "2026-12-24T09:05:00.000Z",
    summary: ZUSAMMENFASSUNG,
    result: {
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: zusage },
      nextSteps: [
        { who: "customer", what: schritt, until: "2026-12-28" },
        { who: "counterparty", what: SCHRITT_PRAXIS, until: null },
      ],
    },
    ...felder,
  });

function angefragteTexte({ messages: [{ content }] }) {
  return JSON.parse(typeof content === "string" ? content : content.map(({ text }) => text).join(""));
}

const systemtext = ({ system }) => (typeof system === "string" ? system : system.map(({ text }) => text).join("\n"));

export const deutschGespeichert = (id, felder = {}) => {
  const anruf = eingehenderAnruf(id, { ...felder, language: "de" });
  const { counterpartyAnswer: antwort, nextSteps: schritte } = anruf.result;
  return {
    ...anruf,
    summary: DEUTSCH[anruf.summary],
    result: {
      ...anruf.result,
      counterpartyAnswer: { ...antwort, text: DEUTSCH[antwort.text] },
      nextSteps: schritte.map((schritt) => ({ ...schritt, what: DEUTSCH[schritt.what] })),
    },
  };
};
export const unveraendert = (texte) => texte;

export async function starteUebersetzer() {
  const lage = { ergebnisseScheitern: false, verforme: unveraendert, woerterbuch: WOERTERBUCH, gehalten: null, haeltFest: () => true };
  const abgebrochen = [];
  const server = await starteAnbieterServer(({ body, res, vermerke }) => {
    res.on("close", () => {
      if (!res.writableEnded) abgebrochen.push(body);
    });
    const anfrage = JSON.parse(body);
    const texte = angefragteTexte(anfrage);
    const [, sprache] = ZIELSPRACHE.exec(systemtext(anfrage));
    const schemaFehler = ungueltigesWerkzeugschema(anfrage);
    const istErgebnis = texte.some((text) => ERGEBNISTEXTE.has(text));
    const antworte = () => {
      if (schemaFehler) {
        res.writeHead(HTTP_UNGUELTIG, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `tools.${schemaFehler.name}: input_schema is not valid JSON Schema (draft 2020-12)` } }));
      }
      const scheitert = istErgebnis && lage.ergebnisseScheitern;
      res.writeHead(scheitert ? HTTP_FEHLER : HTTP_OK, { "content-type": "application/json" });
      if (scheitert) return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } }));
      const uebersetzt = uebersetzungNachSchema(anfrage, texte, (text) => lage.woerterbuch[sprache]?.[text] ?? `«${sprache}» ${text}`);
      const antwort = toolUse(anfrage.tool_choice.name, { texte: Array.isArray(uebersetzt) ? lage.verforme(uebersetzt) : uebersetzt });
      return res.end(JSON.stringify(makeJsonMessage("msg_uebersetzung")([antwort])));
    };
    if (istErgebnis && lage.gehalten && lage.haeltFest(texte)) lage.gehalten.push(antworte);
    else antworte();
    vermerke({ texte, sprache, istErgebnis, body });
  });
  return Object.assign(server, {
    lage,
    abgebrocheneAnfragen: () => abgebrochen.length,
    ergebnisAnfragen: () => server.anfragen.filter(({ istErgebnis }) => istErgebnis),
    ergebnisAnfragenAuf: (gesucht) => server.anfragen.filter(({ istErgebnis, sprache }) => istErgebnis && sprache === gesucht),
    beantworteWartende() {
      const wartend = lage.gehalten;
      lage.gehalten = [];
      for (const antworte of wartend) antworte();
    },
    freigeben() {
      const wartend = lage.gehalten ?? [];
      lage.gehalten = null;
      for (const antworte of wartend) antworte();
    },
  });
}

export const starteHermes = (modell, anrufe, env = {}) =>
  starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-ganzes-ergebnis", LLM_BREAKER_THRESHOLD: "1000", RETENTION_DAYS: "3650", MCP_UI_ENABLED: "true", ...env },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }], calls: anrufe }),
  });

export async function werkzeug(srv, name, argumente) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

export const abruf = (srv, callId, language = "de") => werkzeug(srv, "get_call_result", { call_id: callId, language });
export const ergebnisVon = async (srv, callId) => ergebnisFelder("get_call_result", (await abruf(srv, callId)).structuredContent);

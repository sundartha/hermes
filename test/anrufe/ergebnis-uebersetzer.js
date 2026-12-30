import assert from "node:assert/strict";

import { mcpPost, readToolResult, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { ergebnisFelder } from "./ergebnis-ueber-werkzeuge.js";

export { DEUTSCH, VIER_TEXTE, WOERTERBUCH, ZUSAGE, deutschGespeichert, eingehenderAnruf, starteUebersetzer, unveraendert } from "./uebersetzer-attrappe.js";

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

export const starteHermes = (modell, anrufe, env = {}) =>
  starteHermesAufTestdatenbank({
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

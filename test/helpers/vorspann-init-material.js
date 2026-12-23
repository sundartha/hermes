import assert from "node:assert/strict";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { initInhaltAufPglite } from "../anrufe/init-inhalt-pglite.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_TEST_PEER_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { agentKonfig } from "./el-vorlage-variablen.mjs";

const HTTP_OK = 200;

export const OBJECTIVE = "Termin am Donnerstag vereinbaren (EL-START)";

const TENANT_A = "tenant-a";

const RESULT_POLL_MS = "150";

function placeCall(srv, identity, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: `Es geht um Folgendes: ${OBJECTIVE}.`, ...auftrag }),
  });
}

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${TENANT_A}`,
  ELEVENLABS_RESULT_POLL_MS: RESULT_POLL_MS,
});

export async function withVorspann(options, run) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ...options.env },
    seed: options.seed,
    ownerNumber: options.ownerNumber,
  });
  try {
    return await run({ srv });
  } finally {
    await srv.stop();
  }
}

export async function vorspannInit(srv, identity, auftrag = {}) {
  const res = await placeCall(srv, identity, auftrag);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, `Vorbedingung: der Anruf muss ueberhaupt starten: ${antwort}`);
  assert.ok(srv.vorspannAttrappe.pfade.includes("/v2/calls"), "Vorbedingung: der Vorspann-Anruf wurde gewaehlt");
  return initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
}

const PLATZHALTER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const LEER = "";
export const rendern = (satz, variablen) =>
  satz.replace(PLATZHALTER, (treffer, name) => String(variablen[name] ?? LEER));

function stringBlaetter(wert) {
  if (typeof wert === "string") return [wert];
  if (!wert || typeof wert !== "object") return [];
  return Object.values(wert).flatMap(stringBlaetter);
}

export function agentMaterial(inhalt) {
  return stringBlaetter([inhalt.dynamic_variables, inhalt.conversation_config_override]).join("\n");
}

export const agentPrompt = (datei) => agentKonfig(datei).agent.prompt.prompt;

export const materialMitAgentDatei = (inhalt, datei) =>
  [agentMaterial(inhalt), rendern(agentPrompt(datei), inhalt.dynamic_variables)].join("\n");

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "../../src/config.ts";

import { elevenLabsSchluessel, SCHLUESSELBUND_HINWEIS } from "./schluesselbund.mjs";
import { VORLAGE_REL } from "./elevenlabs-besitz.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const ZIEL_AGENT_FEHLT =
  "Kein Ziel-Agent: weder als Argument genannt noch ELEVENLABS_AGENT_ID gesetzt. Staging und Live teilen ein ElevenLabs-Konto; ohne ausdrueckliches Ziel wird nichts gelesen oder geschrieben.";
export const AGENTEN_PFAD_PREFIX = "/v1/convai/agents/";

const ABRUF_TIMEOUT_MS = 15000;
export const FEHLER_VORSCHAU_ZEICHEN = 400;
const SCHLUESSEL_MASKE = "<ELEVENLABS_API_KEY>";

const { apiBase } = config.voice.elevenLabsPlayTts;
const apiKey = elevenLabsSchluessel(config.voice.elevenLabsPlayTts.apiKey);

export function zielAgentId(argument) {
  return argument || config.voice.elevenLabsOutbound.agentId || null;
}

export function ohneSchluessel(text) {
  if (!apiKey) return text;
  return text.replaceAll(apiKey, SCHLUESSEL_MASKE);
}

export function schluesselFehlt() {
  if (apiKey) return null;
  return `ELEVENLABS_API_KEY ist leer - ohne Schluessel ist der Live-Agent nicht lesbar. ${SCHLUESSELBUND_HINWEIS}`;
}

async function holeVomAnbieter(pfad, fristMs) {
  try {
    return await fetch(`${apiBase}${pfad}`, {
      headers: { "xi-api-key": apiKey },
      signal: AbortSignal.timeout(fristMs),
    });
  } catch (err) {
    throw new Error(
      `GET ${apiBase}${pfad} -> nicht erreichbar (Zeitlimit ${fristMs} ms): ${ohneSchluessel(err.message)}`,
      { cause: err },
    );
  }
}

export async function holeLiveAgenten(agentId, fristMs = ABRUF_TIMEOUT_MS) {
  const pfad = `${AGENTEN_PFAD_PREFIX}${agentId}`;
  const antwort = await holeVomAnbieter(pfad, fristMs);
  const text = await antwort.text();
  if (!antwort.ok) {
    const anfang = ohneSchluessel(text.slice(0, FEHLER_VORSCHAU_ZEICHEN));
    throw new Error(`GET ${pfad} -> HTTP ${antwort.status}: ${anfang}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`GET ${pfad} -> Antwort ist kein JSON: ${ohneSchluessel(err.message)}`, {
      cause: err,
    });
  }
}

export function ladeVorlage() {
  const pfad = join(REPO_ROOT, VORLAGE_REL);
  let text;
  try {
    text = readFileSync(pfad, "utf8");
  } catch (err) {
    throw new Error(`${VORLAGE_REL} nicht lesbar: ${err.message}`, { cause: err });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${VORLAGE_REL} ist kein gueltiges JSON: ${err.message}`, { cause: err });
  }
}

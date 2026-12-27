import { readFileSync } from "node:fs";
import { basename } from "node:path";

const AGENT_ORDNER = "elevenlabs/agent_configs";
const WERKZEUG_ORDNER = "elevenlabs/tool_configs";

export const AGENT_DATEIEN = ["staging.json", "produktion.json"];
export const WERKZEUG_NAMEN = ["get_consult", "look_up"];
export const ZUORDNUNG_PFAD = "elevenlabs/agents.json";

const SYSTEM_VARIABLE_PREFIX = "system__";

const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export function agentDateiPfad(datei) {
  return `${AGENT_ORDNER}/${datei}`;
}

export function werkzeugOrdner(datei) {
  return `${WERKZEUG_ORDNER}/${basename(datei, ".json")}`;
}

export function werkzeugDateiPfad(name, datei) {
  return `${werkzeugOrdner(datei)}/${name}.json`;
}

export function ladeAgentDatei(datei) {
  return JSON.parse(readFileSync(agentDateiPfad(datei), "utf8"));
}

export function agentKonfig(datei) {
  return ladeAgentDatei(datei).conversation_config;
}

export function ladeWerkzeug(name, datei) {
  return JSON.parse(readFileSync(werkzeugDateiPfad(name, datei), "utf8"));
}

export const rendern = (satz, variablen) =>
  satz.replace(PLACEHOLDER_PATTERN, (_treffer, name) => String(variablen[name] ?? ""));

function placeholderNamesIn(text) {
  const gefunden = new Set();
  for (const treffer of text.matchAll(PLACEHOLDER_PATTERN)) if (!treffer[1].startsWith(SYSTEM_VARIABLE_PREFIX)) gefunden.add(treffer[1]);
  return gefunden;
}

function voicemailMessageOf(agent) {
  const builtInTools = agent.prompt.built_in_tools;
  const detection = builtInTools.voicemail_detection;
  return detection.params.voicemail_message;
}

function verbrauchteVariableVon(eigenschaft) {
  const name = eigenschaft.dynamic_variable;
  if (typeof name !== "string" || !name) return null;
  return name.startsWith(SYSTEM_VARIABLE_PREFIX) ? null : name;
}

function toolVariableNamesIn(werkzeug) {
  const gefunden = new Set();
  const schema = werkzeug.api_schema?.request_body_schema;
  for (const eigenschaft of Object.values(schema?.properties ?? {})) {
    const name = verbrauchteVariableVon(eigenschaft);
    if (name) gefunden.add(name);
  }
  return gefunden;
}

function agentPlaceholderNames(datei) {
  const agent = agentKonfig(datei).agent;
  return [
    ...placeholderNamesIn(agent.prompt.prompt),
    ...placeholderNamesIn(agent.first_message),
    ...placeholderNamesIn(voicemailMessageOf(agent)),
  ];
}

export function templatePlaceholderNames(dateien = AGENT_DATEIEN) {
  return new Set([
    ...dateien.flatMap(agentPlaceholderNames),
    ...dateien.flatMap((datei) => WERKZEUG_NAMEN.flatMap((name) => [...toolVariableNamesIn(ladeWerkzeug(name, datei))])),
  ]);
}

import { registerHooks } from "node:module";
import { env } from "node:process";

export const TTS_AUSTAUSCH_VARIABLE = "TEST_VORLAGE_TTS_AUSTAUSCH";
export const PROMPT_AUSTAUSCH_VARIABLE = "TEST_VORLAGE_PROMPT_AUSTAUSCH";
export const AUSTAUSCH_DATEI_VARIABLE = "TEST_VORLAGE_AUSTAUSCH_DATEI";
const STANDARD_DATEI = "staging.json";
const AGENT_DATEIEN = "/elevenlabs/agent_configs/";

export function mitAusgetauschtemTts(dateiText, tts) {
  const datei = JSON.parse(dateiText);
  Object.assign(datei.conversation_config.tts, tts);
  return JSON.stringify(datei);
}

export function mitAusgetauschtemPrompt(dateiText, prompt) {
  const datei = JSON.parse(dateiText);
  const { agent } = datei.conversation_config;
  agent.prompt.prompt = prompt;
  return JSON.stringify(datei);
}

function ausgetauscht(text) {
  const tts = env[TTS_AUSTAUSCH_VARIABLE];
  const prompt = env[PROMPT_AUSTAUSCH_VARIABLE];
  const mitTts = tts ? mitAusgetauschtemTts(text, JSON.parse(tts)) : text;
  return prompt ? mitAusgetauschtemPrompt(mitTts, prompt) : mitTts;
}

registerHooks({
  load(url, kontext, weiter) {
    const geladen = weiter(url, kontext);
    const datei = `${AGENT_DATEIEN}${env[AUSTAUSCH_DATEI_VARIABLE] || STANDARD_DATEI}`;
    const austausch = env[TTS_AUSTAUSCH_VARIABLE] || env[PROMPT_AUSTAUSCH_VARIABLE];
    if (!austausch || !url.endsWith(datei)) return geladen;
    return { ...geladen, source: ausgetauscht(String(geladen.source)) };
  },
});

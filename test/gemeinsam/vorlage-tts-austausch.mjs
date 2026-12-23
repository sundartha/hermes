import { registerHooks } from "node:module";
import { env } from "node:process";

export const TTS_AUSTAUSCH_VARIABLE = "TEST_VORLAGE_TTS_AUSTAUSCH";
export const AUSTAUSCH_DATEI_VARIABLE = "TEST_VORLAGE_AUSTAUSCH_DATEI";
const STANDARD_DATEI = "staging.json";
const AGENT_DATEIEN = "/elevenlabs/agent_configs/";

export function mitAusgetauschtemTts(dateiText, tts) {
  const datei = JSON.parse(dateiText);
  Object.assign(datei.conversation_config.tts, tts);
  return JSON.stringify(datei);
}

registerHooks({
  load(url, kontext, weiter) {
    const geladen = weiter(url, kontext);
    const datei = `${AGENT_DATEIEN}${env[AUSTAUSCH_DATEI_VARIABLE] || STANDARD_DATEI}`;
    const tts = env[TTS_AUSTAUSCH_VARIABLE];
    if (!tts || !url.endsWith(datei)) return geladen;
    return { ...geladen, source: mitAusgetauschtemTts(String(geladen.source), JSON.parse(tts)) };
  },
});

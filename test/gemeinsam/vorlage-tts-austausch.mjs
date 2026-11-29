import { registerHooks } from "node:module";
import { env } from "node:process";

export const TTS_AUSTAUSCH_VARIABLE = "TEST_VORLAGE_TTS_AUSTAUSCH";
const VORLAGE_ENDUNG = "/elevenlabs/agent_configs/outbound-agent.template.json";

export function mitAusgetauschtemTts(vorlagenText, tts) {
  const vorlage = JSON.parse(vorlagenText);
  Object.assign(vorlage.agent.conversation_config.tts, tts);
  return JSON.stringify(vorlage);
}

registerHooks({
  load(url, kontext, weiter) {
    const geladen = weiter(url, kontext);
    const austausch = env[TTS_AUSTAUSCH_VARIABLE];
    if (!austausch || !url.endsWith(VORLAGE_ENDUNG)) return geladen;
    return { ...geladen, source: mitAusgetauschtemTts(String(geladen.source), JSON.parse(austausch)) };
  },
});

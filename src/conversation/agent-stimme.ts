import { createRequire } from "node:module";

const VORLAGE_PFAD = "../../elevenlabs/agent_configs/outbound-agent.template.json";

interface VorlagenDatei {
  agent: { conversation_config: Record<string, unknown> & { tts?: VorlagenTts } };
}

const ladeBeiBedarf: (pfad: string) => VorlagenDatei = createRequire(import.meta.url);

export interface VorlagenTts {
  model_id?: string;
  stability?: number;
  similarity_boost?: number;
  speed?: number;
}

export type StimmEinstellungen = Readonly<{
  stability: number;
  similarity_boost: number;
  speed?: number;
}>;
export type AgentStimme = Readonly<{ model?: string; voiceSettings?: StimmEinstellungen }>;

export function vorlagenKonfiguration(): VorlagenDatei["agent"]["conversation_config"] {
  return ladeBeiBedarf(VORLAGE_PFAD).agent.conversation_config;
}

export function agentTtsModell(): string | undefined {
  return stimmeAusVorlage(vorlagenKonfiguration().tts).model;
}

export function stimmeAusVorlage(tts: VorlagenTts | undefined): AgentStimme {
  if (!tts) return {};
  const { model_id: model, stability, similarity_boost: similarityBoost, speed } = tts;
  return {
    ...(model === undefined ? {} : { model }),
    ...(stability !== undefined && similarityBoost !== undefined
      ? {
          voiceSettings: {
            stability,
            similarity_boost: similarityBoost,
            ...(speed === undefined ? {} : { speed }),
          },
        }
      : {}),
  };
}

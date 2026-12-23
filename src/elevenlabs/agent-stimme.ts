import { createRequire } from "node:module";
import type { config as Konfiguration } from "../config.ts";

const ELEVENLABS_ORDNER = "../../elevenlabs/";
const ZUORDNUNG_PFAD = `${ELEVENLABS_ORDNER}agents.json`;
const STANDARD_DATEI = "agent_configs/staging.json";

type Konfiguration = Record<string, unknown> & { tts?: VorlagenTts; agent?: { prompt?: { prompt?: string } } };

interface AgentDatei {
  conversation_config: Konfiguration;
}

export interface AgentZuordnung {
  agents: readonly { config: string; id: string }[];
}

const ladeBeiBedarf: (pfad: string) => AgentDatei & AgentZuordnung = createRequire(import.meta.url);
const ladeKonfiguration: (pfad: string) => { config: typeof Konfiguration } = createRequire(import.meta.url);

export interface VorlagenTts {
  model_id?: string;
  stability?: number;
  similarity_boost?: number;
  speed?: number;
  expressive_mode?: boolean;
}

export type StimmEinstellungen = Readonly<{
  stability: number;
  similarity_boost: number;
  speed?: number;
}>;
export type AgentStimme = Readonly<{ model?: string; voiceSettings?: StimmEinstellungen }>;

export function agentDateiFuer(agentId: string, zuordnung: AgentZuordnung): string {
  return zuordnung.agents.find((eintrag) => eintrag.id === agentId)?.config ?? STANDARD_DATEI;
}

export function alleAgentDateien(): readonly string[] {
  return ladeBeiBedarf(ZUORDNUNG_PFAD).agents.map((eintrag) => eintrag.config);
}

export function agentKonfiguration(datei: string): Konfiguration {
  return ladeBeiBedarf(`${ELEVENLABS_ORDNER}${datei}`).conversation_config;
}

export function vorlagenKonfiguration(): Konfiguration {
  const { agentId } = ladeKonfiguration("../config.ts").config.voice.elevenLabsOutbound;
  const datei = agentDateiFuer(agentId, ladeBeiBedarf(ZUORDNUNG_PFAD));
  return agentKonfiguration(datei);
}

export function agentTtsModell(): string | undefined {
  return stimmeAusVorlage(vorlagenKonfiguration().tts).model;
}

export function agentAusdrucksmodus(): boolean {
  return vorlagenKonfiguration().tts?.expressive_mode === true;
}

export function agentStimme(): AgentStimme {
  return stimmeAusVorlage(vorlagenKonfiguration().tts);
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

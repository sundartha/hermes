import { ANRUFSTART_WARTEFRIST_MAX_MS, ANRUF_STEUERN_FRIST_MS } from "../begriffe/anrufe.ts";
import { NICHT_ERREICHT_FRIST_MS } from "../elevenlabs/nicht-erreicht-frist.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { VORSPANN_TTS_FRIST_MS } from "../elevenlabs/registry.ts";

export { ANRUF_STEUERN_FRIST_MS };
const HOP_PUFFER_SEKUNDEN = 5;
const HOP_PUFFER_MS = HOP_PUFFER_SEKUNDEN * MS_PER_SECOND;

export function placeCallHopFristMs(briefingFristMs: number): number {
  const schritte = briefingFristMs + VORSPANN_TTS_FRIST_MS + ANRUF_STEUERN_FRIST_MS;
  return Math.max(MS_PER_MINUTE, schritte + HOP_PUFFER_MS);
}

const BEGINN_PUFFER_MS = MS_PER_MINUTE;

export const ANRUF_BEGINN_FRIST_MS =
  ANRUFSTART_WARTEFRIST_MAX_MS + VORSPANN_TTS_FRIST_MS + ANRUF_STEUERN_FRIST_MS + NICHT_ERREICHT_FRIST_MS + BEGINN_PUFFER_MS;

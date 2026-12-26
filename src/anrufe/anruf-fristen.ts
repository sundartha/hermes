import { ANRUF_BEGINN_FRIST_MS, ANRUF_STEUERN_FRIST_MS } from "../begriffe/eingang.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";
import { VORSPANN_TTS_FRIST_MS } from "../elevenlabs/registry.ts";

export { ANRUF_BEGINN_FRIST_MS, ANRUF_STEUERN_FRIST_MS };
const HOP_PUFFER_SEKUNDEN = 5;
const HOP_PUFFER_MS = HOP_PUFFER_SEKUNDEN * MS_PER_SECOND;

export function placeCallHopFristMs(briefingFristMs: number): number {
  const schritte = briefingFristMs + VORSPANN_TTS_FRIST_MS + ANRUF_STEUERN_FRIST_MS;
  return Math.max(MS_PER_MINUTE, schritte + HOP_PUFFER_MS);
}

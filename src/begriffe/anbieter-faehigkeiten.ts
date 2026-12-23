import { PROVIDER } from "./nummern-vergabe.ts";

export const CAPABILITY = Object.freeze({
  PLAY_AUDIO_TTS: "playAudioTts",
});

const PROVIDER_CAPABILITIES: Readonly<Record<string, Readonly<Record<string, boolean>>>> = Object.freeze({
  [PROVIDER.TELNYX]: Object.freeze({
    [CAPABILITY.PLAY_AUDIO_TTS]: true,
  }),
});

export function providerSupports(provider: string, capability: string): boolean {
  return PROVIDER_CAPABILITIES[provider]?.[capability] === true;
}

import { z } from "zod";

const EIGENE_STIMME = z.object({
  conversation_config: z.object({ tts: z.object({ voice_id: z.string().min(1) }) }),
});

const OVERRIDE_FREIGEGEBEN = z.object({
  platform_settings: z.object({
    overrides: z.object({
      conversation_config_override: z.object({ tts: z.object({ voice_id: z.literal(true) }) }),
    }),
  }),
});

export function stimmenAnzahlVon({
  angefordert,
  agent,
  vorspannGespielt,
}: {
  angefordert: string;
  agent: unknown;
  vorspannGespielt: boolean;
}): number | null {
  const gelesen = EIGENE_STIMME.safeParse(agent).data;
  const eigene = gelesen?.conversation_config.tts.voice_id;
  if (eigene === undefined) return null;
  const freigegeben = OVERRIDE_FREIGEGEBEN.safeParse(agent).success;
  const wirksam = freigegeben ? angefordert : eigene;
  return new Set(vorspannGespielt ? [angefordert, wirksam] : [wirksam]).size;
}

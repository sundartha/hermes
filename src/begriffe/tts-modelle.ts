export const TTS_MODELLE: Readonly<Record<string, { tags: boolean }>> = Object.freeze({
  eleven_v4_turbo: { tags: false },
  eleven_v3: { tags: true },
  eleven_v3_conversational: { tags: true },
});

export const modellHatTags = (modell: string): boolean => TTS_MODELLE[modell]?.tags === true;

type VorlagenTtsModell = Readonly<{
  model_id?: string;
  suggested_audio_tags?: readonly unknown[] | null;
}>;

export function pruefeVorlageTts(tts: VorlagenTtsModell | undefined): void {
  const { model_id: modellId, suggested_audio_tags: tagListe }: VorlagenTtsModell = tts ?? {};
  const modell = String(modellId);
  if (!Object.hasOwn(TTS_MODELLE, modell)) {
    throw new Error(
      `unbekanntes_tts_modell: tts.model_id "${modell}" der Agent-Vorlage steht nicht in TTS_MODELLE`,
    );
  }
  if (!modellHatTags(modell) && tagListe?.length) {
    throw new Error(
      `Modell ohne Tags: tts.model_id "${modell}" der Agent-Vorlage traegt suggested_audio_tags`,
    );
  }
}

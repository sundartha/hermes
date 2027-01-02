import { VORSPANN_TTS_FRIST_MS } from "../begriffe/eingang.ts";

export { VORSPANN_TTS_FRIST_MS };

export const VORSPANN_MIN_BYTES_JE_ZEICHEN = 100;

export const VORSPANN_ABLAGE_TTL_MS = 120_000;

export const VORSPANN_ZEILE_PUFFER_MS = 30_000;

const VORSPANN_TAKT_VERZUEGE = 2;

export const vorspannZeileTtlMs = ({
  klingelFristMs,
  wiedergabeFristMs,
  bridgeStartDeadlineMs,
  fristenTaktMs = 0,
}: {
  klingelFristMs: number;
  wiedergabeFristMs: number;
  bridgeStartDeadlineMs: number;
  fristenTaktMs?: number | undefined;
}): number =>
  Math.max(VORSPANN_ABLAGE_TTL_MS, klingelFristMs + Math.max(wiedergabeFristMs, bridgeStartDeadlineMs) + VORSPANN_ZEILE_PUFFER_MS + VORSPANN_TAKT_VERZUEGE * fristenTaktMs);

export const VORSPANN_RUECKFALL = Object.freeze({
  KEINE_CALL_CONTROL_APP: "keine_call_control_app",
  EROEFFNUNG: "eroeffnung",
  TTS_FEHLER: "tts_fehler",
  TTS_UNVOLLSTAENDIG: "tts_unvollstaendig",
  TTS_FRIST: "tts_frist",
  TTS_UNPLAUSIBEL: "tts_unplausibel",
});

export const VORSPANN_WAHL_GRUND = Object.freeze({
  ABGEBROCHEN: "abgebrochen_vor_wahl",
  GESPERRT: "gesperrt_vor_wahl",
  NICHT_ABGESPIELT: "vorspann_nicht_abgespielt",
  EL_FEHLER: "el_fehler",
  EL_FRIST: "el_frist",
  ZUSTAND_FEHLT: "zustand_fehlt",
});

export type VorspannRueckfall = (typeof VORSPANN_RUECKFALL)[keyof typeof VORSPANN_RUECKFALL];

export type VorspannWahlGrund = (typeof VORSPANN_WAHL_GRUND)[keyof typeof VORSPANN_WAHL_GRUND];

export function eroeffnungRueckfall({
  text,
  pflichtsatz,
}: {
  text: string;
  pflichtsatz: string | null | undefined;
}): VorspannRueckfall | null {
  if (!pflichtsatz || !text.startsWith(pflichtsatz)) return VORSPANN_RUECKFALL.EROEFFNUNG;
  return null;
}

export function audioRueckfall({
  audio,
  zeichen,
}: {
  audio: { complete: boolean; bytes: { length: number } };
  zeichen: number;
}): VorspannRueckfall | null {
  if (!audio.complete) return VORSPANN_RUECKFALL.TTS_UNVOLLSTAENDIG;
  if (audio.bytes.length < VORSPANN_MIN_BYTES_JE_ZEICHEN * zeichen) return VORSPANN_RUECKFALL.TTS_UNPLAUSIBEL;
  return null;
}

export function wahlSperrGrund({ aktiv, gesperrt }: { aktiv: boolean; gesperrt: object | null }): VorspannWahlGrund | null {
  if (!aktiv) return VORSPANN_WAHL_GRUND.ABGEBROCHEN;
  if (gesperrt) return VORSPANN_WAHL_GRUND.GESPERRT;
  return null;
}

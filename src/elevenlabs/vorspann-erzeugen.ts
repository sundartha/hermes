import { ergebnisOderNull } from "../telephony/ergebnis-oder-null.ts";
import {
  VORSPANN_RUECKFALL,
  VORSPANN_TTS_FRIST_MS,
  audioRueckfall,
  eroeffnungRueckfall,
} from "./vorspann-pruefung.ts";
import type { VorspannRueckfall } from "./vorspann-pruefung.ts";

const LOG_TAG = "[el-vorspann]";

export const NICHT_ABGESPIELT_URSACHE = Object.freeze({
  START_ABGELEHNT: "start_abgelehnt",
  KEIN_ENDE_EREIGNIS: "kein_ende_ereignis",
});

const ZIFFER = /\d/g;
const ANFANG_LAENGE = 40;

const KEIN_WERT = "-";
let kennung = KEIN_WERT;

export const setzeInstanzKennung = (config: { telemetry?: { telemetryInstanceId?: string | null | undefined } | null | undefined }): void => {
  kennung = config.telemetry?.telemetryInstanceId ?? KEIN_WERT;
};

export const instanzKennung = (): string => kennung;

export const mitInstanz = (zeile: string): string => `${zeile} instanz=${instanzKennung()}`;

const STATUS_ZEICHEN_UNGUELTIG = /[^A-Za-z0-9_.:-]/g;
const STATUS_LAENGE_MAX = 48;

export const statusUrsache = (status: string | number | null | undefined): string =>
  `status_${String(status ?? "null").replace(STATUS_ZEICHEN_UNGUELTIG, "_").slice(0, STATUS_LAENGE_MAX)}`;

export function meldeVorspannRueckfall({ callId, grund, ursache = "" }: { callId: string; grund: string; ursache?: string }): void {
  console.log(mitInstanz(`${LOG_TAG} rueckfall grund=${grund} call=${callId}${ursache ? ` ursache=${ursache}` : ""}`));
}

export function meldeVorspannEroeffnung({ callId, text }: { callId: string; text: string }): void {
  const anfang = JSON.stringify(text.replace(ZIFFER, "#").slice(0, ANFANG_LAENGE));
  console.log(mitInstanz(`${LOG_TAG} eroeffnung laenge=${String(text.length)} anfang=${anfang} call=${callId}`));
}

export function meldeBegruessung({ callId, weg, rahmen, sprache, satz }: { callId: string; weg: string; rahmen: string; sprache: string; satz: string }): void {
  const text = JSON.stringify(satz.replace(ZIFFER, "#"));
  console.log(`[begruessung] call=${callId} weg=${weg} rahmen=${rahmen} sprache=${sprache} zeichen=${String(satz.length)} text=${text}`);
}

export function meldeVorspannMessung({ callId, messung, bezug, ms }: { callId: string; messung: string; bezug: string; ms: number }): void {
  console.log(`${LOG_TAG} ${messung} ${bezug}=${String(ms)} call=${callId}`);
}

export function meldeVorspannAbgespielt(callId: string): void {
  console.log(`${LOG_TAG} offenlegung_abgespielt call=${callId}`);
}

export function meldeVorspannBereit(callId: string): void {
  console.log(`${LOG_TAG} bereit call=${callId}`);
}

interface Hoerprobe {
  bytes: Uint8Array;
  complete: boolean;
}

type SyntheseErgebnis =
  | { quotaErschoepft: true }
  | { quotaErschoepft?: undefined; ok: false }
  | { quotaErschoepft?: undefined; ok: true; wert: { audio: Promise<Hoerprobe>; contentType: string } };

export type Synthese = (text: string, voiceId: string) => Promise<SyntheseErgebnis>;

export interface Eroeffnung {
  text: string;
  pflichtsatz: string | null | undefined;
  voiceId: string | null | undefined;
}

export type Vorspann =
  | { rueckfall: VorspannRueckfall }
  | { text: string; audio: { bytes: Uint8Array; contentType: string } };

const rueckfall = (grund: VorspannRueckfall): { rueckfall: VorspannRueckfall } => ({ rueckfall: grund });

async function synthetisiere({ synthese, text, voiceId }: { synthese: Synthese; text: string; voiceId: string }): Promise<Vorspann> {
  const result = await synthese(text, voiceId);
  if (result.quotaErschoepft) return rueckfall(VORSPANN_RUECKFALL.TTS_QUOTE);
  if (!result.ok) return rueckfall(VORSPANN_RUECKFALL.TTS_FEHLER);
  const audio = await result.wert.audio;
  const grund = audioRueckfall({ audio, zeichen: text.length });
  if (grund) return rueckfall(grund);
  return { text, audio: { bytes: audio.bytes, contentType: result.wert.contentType } };
}

export async function erzeugeVorspann({
  eroeffnung,
  synthese,
  fristMs = VORSPANN_TTS_FRIST_MS,
}: {
  eroeffnung: Eroeffnung;
  synthese: Synthese;
  fristMs?: number;
}): Promise<Vorspann> {
  const { text, pflichtsatz, voiceId } = eroeffnung;
  const eroeffnungsGrund = eroeffnungRueckfall({ text, pflichtsatz });
  if (eroeffnungsGrund) return rueckfall(eroeffnungsGrund);
  if (!voiceId) return rueckfall(VORSPANN_RUECKFALL.TTS_FEHLER);
  const laufendeSynthese = synthetisiere({ synthese, text, voiceId }).catch(() =>
    rueckfall(VORSPANN_RUECKFALL.TTS_FEHLER),
  );
  const ergebnis = await ergebnisOderNull(laufendeSynthese, fristMs);
  return ergebnis ?? rueckfall(VORSPANN_RUECKFALL.TTS_FRIST);
}

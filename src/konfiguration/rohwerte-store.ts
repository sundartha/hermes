import { MS_PER_MINUTE } from "../utils/eingang.ts";
import type { umgebungMit } from "./umgebung.ts";

const WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MAX_MS = MS_PER_MINUTE;
const WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MIN_MS = 100;
const WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MIN_MS = 1000;
const WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MAX_MS = 10_000;
const ELEVENLABS_PLAETZE_STANDARD = 6;
const ELEVENLABS_PLAETZE_RESERVE_STANDARD = 2;
const TELNYX_PLAETZE_STANDARD = 100;
const TELNYX_PLAETZE_RESERVE_STANDARD = 10;

export function rohwerteStore(
  env: {
    DATABASE_URL?: string | undefined;
    ELEVENLABS_PLAETZE?: string | undefined;
    ELEVENLABS_PLAETZE_RESERVE?: string | undefined;
    KENNZAHLEN_DATABASE_URL?: string | undefined;
    QUEUE_BACKEND?: string | undefined;
    TELNYX_PLAETZE?: string | undefined;
    TELNYX_PLAETZE_RESERVE?: string | undefined;
    WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS?: string | undefined;
    WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS?: string | undefined;
  },
  {
    numEnv,
    textEnv,
    plaetzeEnv,
  }: Pick<ReturnType<typeof umgebungMit>, "numEnv" | "textEnv" | "plaetzeEnv">,
): {
  databaseUrl: string;
  kennzahlenDatabaseUrl: string;
  queueBackend: string;
  webhookZustellungLoeschtaktMs: number | undefined;
  webhookZustellungZugriffFristMs: number;
  elevenLabsPlaetze: number;
  elevenLabsPlaetzeReserve: number;
  telnyxPlaetze: number;
  telnyxPlaetzeReserve: number;
} {
  const elevenLabs = plaetzeEnv({
    plaetzeName: "ELEVENLABS_PLAETZE",
    plaetzeRaw: env.ELEVENLABS_PLAETZE,
    plaetzeStandard: ELEVENLABS_PLAETZE_STANDARD,
    reserveName: "ELEVENLABS_PLAETZE_RESERVE",
    reserveRaw: env.ELEVENLABS_PLAETZE_RESERVE,
    reserveStandard: ELEVENLABS_PLAETZE_RESERVE_STANDARD,
  });
  const telnyx = plaetzeEnv({
    plaetzeName: "TELNYX_PLAETZE",
    plaetzeRaw: env.TELNYX_PLAETZE,
    plaetzeStandard: TELNYX_PLAETZE_STANDARD,
    reserveName: "TELNYX_PLAETZE_RESERVE",
    reserveRaw: env.TELNYX_PLAETZE_RESERVE,
    reserveStandard: TELNYX_PLAETZE_RESERVE_STANDARD,
  });
  return {
    databaseUrl: env.DATABASE_URL ?? "",
    kennzahlenDatabaseUrl: env.KENNZAHLEN_DATABASE_URL ?? "",
    queueBackend: textEnv(env.QUEUE_BACKEND, "memory").toLowerCase(),
    webhookZustellungLoeschtaktMs: numEnv(
      "WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS",
      env.WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS,
      {
        fallback: WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MAX_MS,
        min: WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MIN_MS,
        max: WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MAX_MS,
      },
    ),
    webhookZustellungZugriffFristMs: numEnv(
      "WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS",
      env.WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS,
      {
        fallback: WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MIN_MS,
        min: WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MIN_MS,
        max: WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MAX_MS,
      },
    ),
    elevenLabsPlaetze: elevenLabs.plaetze,
    elevenLabsPlaetzeReserve: elevenLabs.reserve,
    telnyxPlaetze: telnyx.plaetze,
    telnyxPlaetzeReserve: telnyx.reserve,
  };
}

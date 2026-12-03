import { MS_PER_MINUTE } from "../utils/timer.ts";
import type { umgebungMit } from "./umgebung.ts";

const WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MAX_MS = MS_PER_MINUTE;
const WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MIN_MS = 100;
const WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MIN_MS = 1000;
const WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MAX_MS = 10_000;

export function rohwerteStore(
  env: {
    STORE_BACKEND?: string | undefined;
    DATABASE_URL?: string | undefined;
    KENNZAHLEN_DATABASE_URL?: string | undefined;
    QUEUE_BACKEND?: string | undefined;
    WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS?: string | undefined;
    WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS?: string | undefined;
  },
  { numEnv, textEnv }: Pick<ReturnType<typeof umgebungMit>, "numEnv" | "textEnv">,
): {
  storeBackend: string;
  databaseUrl: string;
  kennzahlenDatabaseUrl: string;
  queueBackend: string;
  webhookZustellungLoeschtaktMs: number | undefined;
  webhookZustellungZugriffFristMs: number;
} {
  return {
    storeBackend: textEnv(env.STORE_BACKEND, "json").toLowerCase(),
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
  };
}

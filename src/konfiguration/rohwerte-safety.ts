import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";
import type { umgebungMit } from "./umgebung.ts";

const AUFLEGEN_ERNEUT_STANDARD_S = 10;
const AUFLEGEN_ERNEUT_STANDARD_MS = AUFLEGEN_ERNEUT_STANDARD_S * MS_PER_SECOND;

export function rohwerteFristen(
  env: {
    FRISTEN_TAKT_MS?: string | undefined;
    FRISTEN_LIMIT_JE_MANDANT?: string | undefined;
    AUFLEGEN_ERNEUT_MS?: string | undefined;
  },
  { numEnv }: Pick<ReturnType<typeof umgebungMit>, "numEnv">,
): { fristenTaktMs: number; fristenLimitJeMandant: number; auflegenErneutMs: number } {
  const takt = numEnv("FRISTEN_TAKT_MS", env.FRISTEN_TAKT_MS, {
    fallback: 15000,
    min: 1,
    max: 15000,
  });
  return {
    fristenTaktMs: takt,
    fristenLimitJeMandant: numEnv("FRISTEN_LIMIT_JE_MANDANT", env.FRISTEN_LIMIT_JE_MANDANT, {
      fallback: 20,
      min: 1,
      max: 1000,
    }),
    auflegenErneutMs: numEnv("AUFLEGEN_ERNEUT_MS", env.AUFLEGEN_ERNEUT_MS, {
      fallback: AUFLEGEN_ERNEUT_STANDARD_MS,
      min: 1,
      max: MS_PER_MINUTE,
    }),
  };
}

export function rohwerteSafety(
  env: {
    OUTBOUND_FROZEN?: string | undefined;
    ALLOWED_COUNTRY_CODES?: string | undefined;
    MAX_CALLS_PER_HOUR?: string | undefined;
    PER_TARGET_CALL_CAP?: string | undefined;
    PER_TARGET_WINDOW_MS?: string | undefined;
    RATE_LIMIT_PER_MIN?: string | undefined;
    SERVER_INSTANCES?: string | undefined;
    CSRF_ENFORCE?: string | undefined;
    MCP_ALLOWED_ORIGINS?: string | undefined;
    MCP_ORIGIN_ENFORCE?: string | undefined;
    SKIP_TWILIO_SIGNATURE_CHECK?: string | undefined;
    FAKE_ORIGINATE?: string | undefined;
  },
  { boolEnv, csvEnv, numEnv, textEnv }: Pick<ReturnType<typeof umgebungMit>, "boolEnv" | "csvEnv" | "numEnv" | "textEnv">,
): {
  outboundFrozen: boolean;
  allowedCountryCodes: string[];
  maxCallsPerHour: number;
  perTargetCallCap: number;
  perTargetWindowMs: number;
  rateLimitPerMin: number;
  serverInstanzen: number;
  csrfEnforce: boolean;
  mcpAllowedOrigins: string[];
  mcpOriginEnforce: boolean;
  skipTwilioSignatureCheck: boolean;
  fakeOriginate: boolean;
} {
  return {
    outboundFrozen: boolEnv("OUTBOUND_FROZEN", env.OUTBOUND_FROZEN, { fallback: false }),
    allowedCountryCodes: csvEnv(textEnv(env.ALLOWED_COUNTRY_CODES, "+49,+33,+44")),
    maxCallsPerHour: numEnv("MAX_CALLS_PER_HOUR", env.MAX_CALLS_PER_HOUR, {
      fallback: 6,
      min: 0,
    }),
    perTargetCallCap: numEnv("PER_TARGET_CALL_CAP", env.PER_TARGET_CALL_CAP, {
      fallback: 3,
      min: 0,
    }),
    perTargetWindowMs: numEnv("PER_TARGET_WINDOW_MS", env.PER_TARGET_WINDOW_MS, {
      fallback: MS_PER_DAY,
      min: 1,
    }),
    rateLimitPerMin: numEnv("RATE_LIMIT_PER_MIN", env.RATE_LIMIT_PER_MIN, {
      fallback: 120,
      min: 0,
    }),
    serverInstanzen: numEnv("SERVER_INSTANCES", env.SERVER_INSTANCES, { fallback: 1, min: 1 }),
    csrfEnforce: boolEnv("CSRF_ENFORCE", env.CSRF_ENFORCE, { fallback: true }),
    mcpAllowedOrigins: csvEnv(env.MCP_ALLOWED_ORIGINS),
    mcpOriginEnforce: boolEnv("MCP_ORIGIN_ENFORCE", env.MCP_ORIGIN_ENFORCE, {
      fallback: true,
    }),
    skipTwilioSignatureCheck: boolEnv(
      "SKIP_TWILIO_SIGNATURE_CHECK",
      env.SKIP_TWILIO_SIGNATURE_CHECK,
      { fallback: false },
    ),
    fakeOriginate: boolEnv("FAKE_ORIGINATE", env.FAKE_ORIGINATE, { fallback: false }),
  };
}

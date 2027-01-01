import { Router, type Request, type Response } from "express";
import { STATUS_PATH } from "../begriffe/eingang.ts";
import {
  AUTH_FAILED_GRUND,
  makeKeyedSingleFlight,
  createRateLimiter,
  HTTP_OK,
  HTTP_SERVICE_UNAVAILABLE,
  innerhalbFrist,
  jetztMs,
} from "../utils/eingang.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.ts";
import { fruehwarnung as spiegelFruehwarnung } from "./intern-anrufe-laufend.ts";
import { AUSGEHEND_JE_KUNDE } from "../store/eingang.js";

export const ANRUFE_KOPF = "x-hermes-anrufe";
const STATUS_TOKEN_MIN_LENGTH = 32;
const DATENBANK_FRIST_MS = 2000;
const ABRUFE_PRO_MINUTE = 30;

interface Grenzkonfiguration {
  safety: {
    outboundFrozen: boolean;
    maxCallsPerHour: number;
    perTargetCallCap: number;
    perTargetWindowMs: number;
    rateLimitPerMin: number;
  };
  billing: { minutenJeTarif: Record<"starter" | "plus" | "business", { minuten: number }> };
  store: {
    elevenLabsPlaetze: number;
    elevenLabsPlaetzeReserve: number;
    telnyxPlaetze: number;
    telnyxPlaetzeReserve: number;
  };
  auth: { statusToken: unknown; loginRateLimitPerMin: number };
}

interface Statuskonfiguration extends Grenzkonfiguration {
  server: { deployedCommit: string };
  telemetry: { telemetryInstanceId: string };
  voice?: { elevenLabsOutbound?: { apiBase?: string } };
  telephony?: { telnyxApiBase?: string; telnyxPublicKey?: string };
}

type Fruehwarnung = ReturnType<typeof spiegelFruehwarnung>;

interface Abhaengigkeiten {
  config: Statuskonfiguration;
  store: Parameters<typeof spiegelFruehwarnung>[0] & { pruefeVerbindung: () => Promise<unknown> };
  datenbankFristMs?: number;
  fruehwarnung?: () => Fruehwarnung | Promise<Fruehwarnung>;
}

function statusSchluesselAbgewiesen(config: Statuskonfiguration, req: Request, res: Response): boolean {
  const schluessel = {
    erwartet: config.auth.statusToken,
    mindestLaenge: STATUS_TOKEN_MIN_LENGTH,
    grund: AUTH_FAILED_GRUND.STATUS_TOKEN,
  };
  return bearerAbgewiesen(schluessel, req, res);
}

function antwortet(versuch: Promise<unknown>): Promise<boolean> {
  return versuch.then(
    () => true,
    () => false,
  );
}

function eigeneAdresse(adresse: string | undefined, standard: string): boolean {
  return adresse !== undefined && adresse !== standard;
}

async function anrufLage(config: Statuskonfiguration): Promise<"gesperrt" | "attrappe" | "echt"> {
  const { ELEVENLABS_API_BASE_STANDARD, TELNYX_API_BASE_STANDARD } = await import("../config.ts");
  if (config.safety.outboundFrozen) return "gesperrt";
  const elevenLabs = config.voice?.elevenLabsOutbound?.apiBase;
  const telnyx = config.telephony?.telnyxApiBase;
  const attrappe = eigeneAdresse(elevenLabs, ELEVENLABS_API_BASE_STANDARD) && eigeneAdresse(telnyx, TELNYX_API_BASE_STANDARD);
  return attrappe ? "attrappe" : "echt";
}

async function wirksameGrenzen({ safety, billing, store: anbieterPlaetze, auth }: Grenzkonfiguration) {
  const { fristenEinstellungen } = await import("../config.ts");
  return {
    MAX_CALLS_PER_HOUR: safety.maxCallsPerHour,
    PER_TARGET_CALL_CAP: safety.perTargetCallCap,
    PER_TARGET_WINDOW_MS: safety.perTargetWindowMs,
    AUSGEHEND_JE_KUNDE,
    MINUTEN_STARTER: billing.minutenJeTarif.starter.minuten,
    MINUTEN_PLUS: billing.minutenJeTarif.plus.minuten,
    MINUTEN_PRO: billing.minutenJeTarif.business.minuten,
    FRISTEN_TAKT_MS: fristenEinstellungen.fristenTaktMs,
    RATE_LIMIT_PER_MIN: safety.rateLimitPerMin,
    LOGIN_RATE_LIMIT_PER_MIN: auth.loginRateLimitPerMin,
    ELEVENLABS_PLAETZE: anbieterPlaetze.elevenLabsPlaetze,
    ELEVENLABS_PLAETZE_RESERVE: anbieterPlaetze.elevenLabsPlaetzeReserve,
    TELNYX_PLAETZE: anbieterPlaetze.telnyxPlaetze,
    TELNYX_PLAETZE_RESERVE: anbieterPlaetze.telnyxPlaetzeReserve,
  };
}

export function makeInternStatusRoutes({
  config,
  store,
  datenbankFristMs = DATENBANK_FRIST_MS,
  fruehwarnung = () => spiegelFruehwarnung(store, jetztMs()),
}: Abhaengigkeiten): Router {
  const router = Router();
  const begrenzer = createRateLimiter(ABRUFE_PRO_MINUTE);
  const probeDerDatenbank = makeKeyedSingleFlight(async () => store.pruefeVerbindung());

  async function zustand() {
    const datenbank = await innerhalbFrist(antwortet(probeDerDatenbank()), datenbankFristMs, () => undefined);
    const { inboundSignatureVerifier } = await import("../telephony/registry.ts");
    const telnyxSignaturSchluessel = inboundSignatureVerifier().schluesselGueltig(config.telephony?.telnyxPublicKey) ? "ok" : "fehlt";
    const grenzen = await wirksameGrenzen(config);
    return { datenbank, commit: config.server.deployedCommit, instanz: config.telemetry.telemetryInstanceId, telnyxSignaturSchluessel, grenzen, ...(await Promise.resolve(fruehwarnung())) };
  }

  router.get(STATUS_PATH, begrenzer, (req, res, next) => {
    if (statusSchluesselAbgewiesen(config, req, res)) return;
    zustand()
      .then(async (punkte) => {
        res.set(ANRUFE_KOPF, await anrufLage(config));
        res.status(punkte.datenbank ? HTTP_OK : HTTP_SERVICE_UNAVAILABLE).json(punkte);
      })
      .catch(next);
  });

  return router;
}

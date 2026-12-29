import { Router } from "express";
import { STATUS_PATH } from "../begriffe/eingang.ts";
import {
  AUTH_FAILED_GRUND,
  makeKeyedSingleFlight,
  createRateLimiter,
  HTTP_OK,
  HTTP_SERVICE_UNAVAILABLE,
  jetztMs,
  loescheWecker,
  stelleWecker,
} from "../utils/eingang.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.js";
import { fruehwarnung as spiegelFruehwarnung } from "./intern-anrufe-laufend.js";
import { AUSGEHEND_JE_KUNDE } from "../store/eingang.js";

export const ANRUFE_KOPF = "x-hermes-anrufe";
const STATUS_TOKEN_MIN_LENGTH = 32;
const DATENBANK_FRIST_MS = 2000;
const ABRUFE_PRO_MINUTE = 30;

function statusSchluesselAbgewiesen(config, req, res) {
  const schluessel = {
    erwartet: config.auth.statusToken,
    mindestLaenge: STATUS_TOKEN_MIN_LENGTH,
    grund: AUTH_FAILED_GRUND.STATUS_TOKEN,
  };
  return bearerAbgewiesen(schluessel, req, res);
}

function innerhalbDerFrist(versuch, fristMs) {
  let zeitgeber;
  const ablauf = new Promise((fertig) => {
    zeitgeber = stelleWecker(() => fertig(false), fristMs);
  });
  const ergebnis = versuch.then(
    () => true,
    () => false,
  );
  return Promise.race([ergebnis, ablauf]).finally(() => loescheWecker(zeitgeber));
}

function eigeneAdresse(adresse, standard) {
  return adresse !== undefined && adresse !== standard;
}

async function anrufLage(config) {
  const { ELEVENLABS_API_BASE_STANDARD, TELNYX_API_BASE_STANDARD } = await import("../config.ts");
  if (config.safety?.outboundFrozen === true) return "gesperrt";
  const elevenLabs = config.voice?.elevenLabsOutbound?.apiBase;
  const telnyx = config.telephony?.telnyxApiBase;
  const attrappe = eigeneAdresse(elevenLabs, ELEVENLABS_API_BASE_STANDARD) && eigeneAdresse(telnyx, TELNYX_API_BASE_STANDARD);
  return attrappe ? "attrappe" : "echt";
}

async function wirksameGrenzen({ safety, billing, store: anbieterPlaetze, auth }) {
  const { fristenEinstellungen } = await import("../config.ts");
  return {
    MAX_CALLS_PER_HOUR: safety.maxCallsPerHour,
    PER_TARGET_CALL_CAP: safety.perTargetCallCap,
    PER_TARGET_WINDOW_MS: safety.perTargetWindowMs,
    AUSGEHEND_JE_KUNDE,
    MINUTEN_STARTER: billing.minutenJeTarif.starter,
    MINUTEN_BESTAND_STARTER: billing.minutenJeTarif.starterAlterPreis?.minuten,
    MINUTEN_PLUS: billing.minutenJeTarif.plus,
    MINUTEN_PRO: billing.minutenJeTarif.business,
    FRISTEN_TAKT_MS: fristenEinstellungen.fristenTaktMs,
    RATE_LIMIT_PER_MIN: safety.rateLimitPerMin,
    LOGIN_RATE_LIMIT_PER_MIN: auth.loginRateLimitPerMin,
    SERVER_INSTANCES: safety.serverInstanzen,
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
}) {
  const router = Router();
  const begrenzer = createRateLimiter(ABRUFE_PRO_MINUTE);
  const probeDerDatenbank = makeKeyedSingleFlight(async () => store.pruefeVerbindung());

  async function zustand() {
    const datenbank = await innerhalbDerFrist(probeDerDatenbank(), datenbankFristMs);
    const { inboundSignatureVerifier } = await import("../telephony/registry.ts");
    const telnyxSignaturSchluessel = inboundSignatureVerifier().schluesselGueltig(config.telephony?.telnyxPublicKey) ? "ok" : "fehlt";
    const grenzen = await wirksameGrenzen(config);
    return { datenbank, commit: config.server.deployedCommit, instanz: config.telemetry.telemetryInstanceId, telnyxSignaturSchluessel, grenzen, ...(await Promise.resolve(fruehwarnung())) };
  }

  router.get(STATUS_PATH, begrenzer, (req, res, next) => {
    if (statusSchluesselAbgewiesen(config, req, res)) return undefined;
    return zustand()
      .then(async (punkte) => {
        res.set(ANRUFE_KOPF, await anrufLage(config));
        res.status(punkte.datenbank ? HTTP_OK : HTTP_SERVICE_UNAVAILABLE).json(punkte);
      })
      .catch(next);
  });

  return router;
}

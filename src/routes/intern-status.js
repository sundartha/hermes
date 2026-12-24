import { Router } from "express";
import { STATUS_PATH } from "../begriffe/betriebswege.ts";
import { AUTH_FAILED_GRUND } from "../util.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.js";
import { fruehwarnung as spiegelFruehwarnung } from "./intern-anrufe-laufend.js";
import { makeKeyedSingleFlight } from "../single-flight.ts";
import { createRateLimiter } from "../middleware.ts";
import { HTTP_OK, HTTP_SERVICE_UNAVAILABLE } from "../utils/http.ts";
import { jetztMs, loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";
import { AUSGEHEND_JE_KUNDE } from "../store.js";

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

function innerhalbDerFrist(versuche, fristMs) {
  let zeitgeber;
  const ablauf = new Promise((fertig) => {
    zeitgeber = stelleWecker(() => fertig(false), fristMs);
  });
  const ergebnisse = versuche.map((versuch) =>
    Promise.race([
      versuch.then(
        () => true,
        () => false,
      ),
      ablauf,
    ]),
  );
  return Promise.all(ergebnisse).finally(() => loescheWecker(zeitgeber));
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
    const flushAbfrage = (async () => {
      if ((await store.letzterFlushGelungen()) !== true) throw new Error("flush");
    })();
    const [datenbank, flush] = await innerhalbDerFrist([probeDerDatenbank(), flushAbfrage], datenbankFristMs);
    const { inboundSignatureVerifier } = await import("../telephony/registry.ts");
    const telnyxSignaturSchluessel = inboundSignatureVerifier().schluesselGueltig(config.telephony?.telnyxPublicKey) ? "ok" : "fehlt";
    const grenzen = await wirksameGrenzen(config);
    return { datenbank, flush, commit: config.server.deployedCommit, telnyxSignaturSchluessel, grenzen, ...(await Promise.resolve(fruehwarnung())) };
  }

  router.get(STATUS_PATH, begrenzer, (req, res, next) => {
    if (statusSchluesselAbgewiesen(config, req, res)) return undefined;
    return zustand()
      .then(async (punkte) => {
        res.set(ANRUFE_KOPF, await anrufLage(config));
        res.status(punkte.datenbank && punkte.flush ? HTTP_OK : HTTP_SERVICE_UNAVAILABLE).json(punkte);
      })
      .catch(next);
  });

  return router;
}

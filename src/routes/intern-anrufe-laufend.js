import { Router } from "express";
import { AUTH_FAILED_GRUND } from "../util.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.js";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { antworteFehler, HTTP_SERVER_ERROR } from "../utils/http.ts";
import { abgewieseneWebhooks } from "../utils/webhook-abweisungen.ts";
import { makeKeyedSingleFlight } from "../single-flight.ts";

export const ANRUFE_LAUFEND_PATH = "/intern/anrufe-laufend";
export const DEPLOY_TOKEN_MIN_LENGTH = 32;

const FEHLER_INTERN = "intern";
const HOECHSTDAUER_MINUTEN = 20;
const HOECHSTDAUER_S = (HOECHSTDAUER_MINUTEN * MS_PER_MINUTE) / MS_PER_SECOND;
const STAND_MAX_ALTER_S = 30;
const STAND_MAX_ALTER_MS = STAND_MAX_ALTER_S * MS_PER_SECOND;
const LESE_FRIST_S = 2;
const LESE_FRIST_MS = LESE_FRIST_S * MS_PER_SECOND;

function laeuft(call, nowMs, store) {
  if (call.status !== ANRUF_AKTIV) return false;
  return !store.classifyCallTime(call, nowMs, store.MAX_CALL_DURATION_CAP_S).expired;
}

export async function laufendeAnrufe(store, nowMs) {
  const calls = await store.aktiveAnrufeAlle();
  return calls.filter((call) => laeuft(call, nowMs, store)).length;
}

function ueberHoechstdauer(call, nowMs, store) {
  if (call.status !== ANRUF_AKTIV) return false;
  const start = { answeredAt: call.answeredAt, startedAt: call.startedAt };
  return store.classifyCallTime(start, nowMs, HOECHSTDAUER_S).expired;
}

function zaehleFruehwarnung(calls, nowMs, store) {
  return {
    webhooksAbgewiesen: abgewieseneWebhooks(),
    anrufeUeberHoechstdauer: calls.filter((call) => ueberHoechstdauer(call, nowMs, store)).length,
  };
}

export function fruehwarnung(store, nowMs) {
  return zaehleFruehwarnung(store.load().calls, nowMs, store);
}

async function warteHoechstens(lesung, fristMs) {
  let zeitgeber;
  const ablauf = new Promise((fertig) => {
    zeitgeber = setTimeout(() => {
      console.error("[fruehwarnung] Anrufe nicht lesbar (Frist)");
      fertig();
    }, fristMs);
  });
  try {
    await Promise.race([lesung, ablauf]);
  } finally {
    clearTimeout(zeitgeber);
  }
}

export function macheFruehwarnung({ store, jetzt = Date.now, maxAlterMs = STAND_MAX_ALTER_MS, fristMs = LESE_FRIST_MS }) {
  let anrufe = null;
  let gelesenUm = Number.NEGATIVE_INFINITY;
  let letzteLesung;
  const liesAnrufe = makeKeyedSingleFlight(async () => {
    gelesenUm = jetzt();
    try {
      anrufe = await store.aktiveAnrufeAlle();
    } catch (fehler) {
      console.error("[fruehwarnung] Anrufe nicht lesbar (Fehler):", fehler.message);
    }
  });

  return async () => {
    if (jetzt() - gelesenUm >= maxAlterMs) letzteLesung = liesAnrufe();
    await warteHoechstens(letzteLesung, fristMs);
    return zaehleFruehwarnung(anrufe ?? store.load().calls, jetzt(), store);
  };
}

export function deployTokenAbgewiesen(config, req, res) {
  const schluessel = {
    erwartet: config.auth.deployToken,
    mindestLaenge: DEPLOY_TOKEN_MIN_LENGTH,
    grund: AUTH_FAILED_GRUND.DEPLOY_TOKEN,
  };
  return bearerAbgewiesen(schluessel, req, res);
}

export function makeInternAnrufeLaufendRoutes({ config, store }) {
  const router = Router();

  router.get(ANRUFE_LAUFEND_PATH, (req, res) => {
    if (deployTokenAbgewiesen(config, req, res)) return;
    laufendeAnrufe(store, Date.now()).then(
      (laufend) => res.json({ laufend }),
      (fehler) => {
        console.error(`[anrufe-laufend] nicht lesbar: ${fehler.message}`);
        antworteFehler(res, HTTP_SERVER_ERROR, FEHLER_INTERN);
      },
    );
  });

  return router;
}

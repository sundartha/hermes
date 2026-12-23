import { Router } from "express";
import { ANRUFE_LAUFEND_PATH } from "../begriffe/betriebswege.ts";
import { AUTH_FAILED_GRUND } from "../util.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.js";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { antworteFehler, HTTP_SERVER_ERROR } from "../utils/http.ts";
import { abgewieseneWebhooks } from "../utils/webhook-abweisungen.ts";
import { makeKeyedSingleFlight } from "../single-flight.ts";
import { jetztMs, loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";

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
  return !store.classifyCallTime(call, nowMs, store.ELEVENLABS_HOECHSTDAUER_S).expired;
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

function zaehle(calls, nowMs, store) {
  return calls.filter((call) => ueberHoechstdauer(call, nowMs, store)).length;
}

function bewachteOderAlle(store) {
  return store.bewachteAnrufe?.() ?? store.load().calls;
}

export function fruehwarnung(store, nowMs) {
  return {
    webhooksAbgewiesen: abgewieseneWebhooks(),
    anrufeUeberHoechstdauer: zaehle(bewachteOderAlle(store), nowMs, store),
  };
}

async function warteHoechstens(lesung, fristMs) {
  let zeitgeber;
  const ablauf = new Promise((fertig) => {
    zeitgeber = stelleWecker(() => {
      console.error("[fruehwarnung] Anrufe nicht lesbar (Frist)");
      fertig();
    }, fristMs);
  });
  try {
    return await Promise.race([lesung, ablauf]);
  } finally {
    loescheWecker(zeitgeber);
  }
}

function makeLeser(store) {
  const stand = {};
  const lies = makeKeyedSingleFlight(async () => {
    try {
      stand.anrufe = await store.laufendeAnrufBeginne();
      stand.gelungen = true;
    } catch (fehler) {
      stand.gelungen = false;
      console.error("[fruehwarnung] Anrufe nicht lesbar (Fehler):", fehler.message);
    }
    return stand.gelungen;
  });
  return { stand, lies };
}

function zaehleStand({ store, stand, nowMs, frisch }) {
  const ausStand = stand.anrufe ? zaehle(stand.anrufe, nowMs, store) : 0;
  if (frisch) return ausStand;
  return Math.max(ausStand, zaehle(bewachteOderAlle(store), nowMs, store));
}

export function macheFruehwarnung({ store, jetzt = jetztMs, maxAlterMs = STAND_MAX_ALTER_MS, fristMs = LESE_FRIST_MS }) {
  const { stand, lies: liesAnrufe } = makeLeser(store);
  let gelesenUm = Number.NEGATIVE_INFINITY;
  let laufend = null;

  function lesungSicherstellen() {
    if (!laufend && jetzt() - gelesenUm >= maxAlterMs) {
      gelesenUm = jetzt();
      laufend = liesAnrufe().finally(() => {
        laufend = null;
      });
    }
    return laufend;
  }

  return async () => {
    const lesung = lesungSicherstellen();
    const ergebnis = lesung ? await warteHoechstens(lesung, fristMs) : stand.gelungen;
    const frisch = ergebnis === true;
    return {
      webhooksAbgewiesen: abgewieseneWebhooks(),
      anrufeUeberHoechstdauer: zaehleStand({ store, stand, nowMs: jetzt(), frisch }),
    };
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
    laufendeAnrufe(store, jetztMs()).then(
      (laufend) => res.json({ laufend }),
      (fehler) => {
        console.error(`[anrufe-laufend] nicht lesbar: ${fehler.message}`);
        antworteFehler(res, HTTP_SERVER_ERROR, FEHLER_INTERN);
      },
    );
  });

  return router;
}

import { Router } from "express";
import { ANRUFE_LAUFEND_PATH, ANRUF_AKTIV } from "../begriffe/eingang.ts";
import {
  AUTH_FAILED_GRUND,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  antworteFehler,
  HTTP_SERVER_ERROR,
  abgewieseneWebhooks,
  makeKeyedSingleFlight,
  fehlerText,
  innerhalbFrist,
  jetztMs,
} from "../utils/eingang.ts";
import { bearerAbgewiesen } from "./bearer-schluessel.js";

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
  const start = { answeredAt: call.answeredAt, startedAt: call.startedAt, maxDurationS: null };
  return store.classifyCallTime(start, nowMs, HOECHSTDAUER_S).expired;
}

function zaehle(calls, nowMs, store) {
  return calls.filter((call) => ueberHoechstdauer(call, nowMs, store)).length;
}

export function fruehwarnung(store, nowMs) {
  return {
    webhooksAbgewiesen: abgewieseneWebhooks(),
    anrufeUeberHoechstdauer: zaehle(store.bewachteAnrufe(), nowMs, store),
  };
}

function meldeFrist() {
  console.error("[fruehwarnung] Anrufe nicht lesbar (Frist)");
}

function makeLeser(store) {
  const stand = { anrufe: [], gelungen: false };
  const lies = makeKeyedSingleFlight(async () => {
    try {
      const beginne = await store.laufendeAnrufBeginne();
      stand.anrufe = beginne.map(({ status, answeredAt }) => ({ status, answeredAt, startedAt: answeredAt }));
      stand.gelungen = true;
    } catch (fehler) {
      stand.gelungen = false;
      console.error("[fruehwarnung] Anrufe nicht lesbar (Fehler):", fehlerText(fehler));
    }
    return stand.gelungen;
  });
  return { stand, lies };
}

function zaehleStand({ store, stand, nowMs, frisch }) {
  const ausStand = zaehle(stand.anrufe, nowMs, store);
  if (frisch) return ausStand;
  return Math.max(ausStand, zaehle(store.bewachteAnrufe(), nowMs, store));
}

export function macheFruehwarnung({
  store,
  jetzt = jetztMs,
  maxAlterMs = STAND_MAX_ALTER_MS,
  fristMs = LESE_FRIST_MS,
}) {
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
    const frisch = lesung ? await innerhalbFrist(lesung, fristMs, meldeFrist) : stand.gelungen;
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
        console.error(`[anrufe-laufend] nicht lesbar: ${fehlerText(fehler)}`);
        antworteFehler(res, HTTP_SERVER_ERROR, FEHLER_INTERN);
      },
    );
  });

  return router;
}

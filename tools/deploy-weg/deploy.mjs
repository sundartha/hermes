import { statusWort } from "./ausgabe.mjs";
import { notfallErlaubt } from "./herkunft.mjs";
import { hermesZugang } from "./netz.mjs";
import { abwarten, AUFWACHEN_TAKTE, ECHTE_UHR } from "./takt.mjs";

const HTTP_OK = 200;
const LIVE = "live";
const ROTE_ENDZUSTAENDE = new Set([
  "build_failed",
  "update_failed",
  "canceled",
  "pre_deploy_failed",
  "deactivated",
]);

function schutzgrenzeMelden(ausgabe, { schritt, ergebnis }) {
  ausgabe.melde("schutzgrenze", { schritt, minuten: ergebnis.minuten });
  return false;
}

export async function aufweckenMelden({ hermes, ausgabe, uhr }, { schritt, takte, grenzeMs }) {
  const wecken = await hermes.aufwecken({ uhr, takte, grenzeMs });
  if (wecken.schutzgrenze) {
    ausgabe.melde("rot_aufwachen_zeitgrenze", { schritt, minuten: wecken.minuten });
    return null;
  }
  if (wecken.frischGeweckt) ausgabe.melde("frisch_geweckt");
  return wecken;
}

function weckenImSchritt(kontext, { schritt, start, grenzeMs }) {
  const { uhr, takte } = kontext;
  const rest = grenzeMs - (uhr.jetzt() - start);
  return aufweckenMelden(kontext, { schritt, takte: takte.aufwachen, grenzeMs: rest });
}

export function statusBeobachter({ render, ausgabe }, { id }) {
  let bisher = null;
  return async () => {
    const { status, daten } = await render.lesen(id);
    if (status !== HTTP_OK) return undefined;
    const zustand = statusWort(daten?.status);
    if (zustand !== bisher) ausgabe.melde("deploy_status", { status: zustand });
    bisher = zustand;
    if (zustand === LIVE) return { live: true };
    if (ROTE_ENDZUSTAENDE.has(zustand)) return { live: false, endzustand: zustand };
    return undefined;
  };
}

export async function produktionAbwarten(kontext, commit) {
  const { hermes, ausgabe, uhr, takte } = kontext;
  const start = uhr.jetzt();
  const grenzeMs = takte.healthz.schutzgrenzeMs;
  if ((await weckenImSchritt(kontext, { schritt: "healthz", start, grenzeMs })) === null) {
    return false;
  }
  const ergebnis = await abwarten({ uhr, ...takte.healthz, start }, async () =>
    (await hermes.commit()) === commit ? true : undefined,
  );
  if (ergebnis.schutzgrenze) return schutzgrenzeMelden(ausgabe, { schritt: "healthz", ergebnis });
  ausgabe.melde("live", { commit });
  return true;
}

async function aufwachen({ hermes, ausgabe }, { uhr, takte }) {
  const rahmen = { schritt: "anrufpause", takte, grenzeMs: takte.schutzgrenzeMs };
  return (await aufweckenMelden({ hermes, ausgabe, uhr }, rahmen)) !== null;
}

function bestaetigt({ ausgabe, an }, { status, daten }) {
  if (status !== HTTP_OK) {
    ausgabe.melde("abbruch_http", { schritt: "anrufpause", http: status });
    return false;
  }
  if (daten?.an === an) return true;
  ausgabe.melde("rot_anrufpause_abweichend");
  return false;
}

async function pauseSetzen(kontext) {
  const antwort = await kontext.hermes.anrufpauseSetzen(kontext.an);
  kontext.ausgabe.melde("anrufpause_angefordert", { http: antwort.status });
  return bestaetigt(kontext, antwort);
}

async function pauseLesen(kontext) {
  if (!bestaetigt(kontext, await kontext.hermes.anrufpauseLesen())) return false;
  kontext.ausgabe.melde("anrufpause_stand", { an: kontext.an });
  return true;
}

export async function anrufpause({
  einstellungen,
  an,
  ausgabe,
  uhr = ECHTE_UHR,
  takte = AUFWACHEN_TAKTE,
}) {
  if (!notfallErlaubt(einstellungen, ausgabe)) return false;
  const hermes = hermesZugang(einstellungen.produktionUrl, einstellungen.deployToken);
  const kontext = { hermes, ausgabe, an };
  if (!(await aufwachen(kontext, { uhr, takte }))) return false;
  if (!(await pauseSetzen(kontext)) || !(await pauseLesen(kontext))) return false;
  if (an) ausgabe.melde("anrufpause_probe");
  return true;
}

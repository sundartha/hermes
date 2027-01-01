import { DEPLOY_ID, statusWort } from "./ausgabe.mjs";
import { notfallErlaubt } from "./herkunft.mjs";
import { hermesZugang } from "./netz.mjs";
import { abwarten, AUFWACHEN_TAKTE, ECHTE_UHR } from "./takt.mjs";

const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_ABGELEHNT_AB = 400;
const HTTP_SERVERFEHLER_AB = 500;
const API = "api";
const LIVE = "live";
const ABGEBROCHEN = "canceled";
export const ABGELOEST = "deactivated";
export const ROLLBACK = "rollback";
export const AUSGANG = Object.freeze({ live: LIVE, gescheitert: "gescheitert", offen: "offen" });
const ROTE_ENDZUSTAENDE = new Set([
  "build_failed",
  "update_failed",
  ABGEBROCHEN,
  "pre_deploy_failed",
  ABGELOEST,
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

export async function deployEndeAbwarten({ render, ausgabe, uhr, takte }, { id, start = uhr.jetzt() }) {
  const ergebnis = await abwarten({ uhr, ...takte.status, start }, statusBeobachter({ render, ausgabe }, { id }));
  if (ergebnis.schutzgrenze) {
    schutzgrenzeMelden(ausgabe, { schritt: "deploy_status", ergebnis });
    return { live: false, offen: true };
  }
  const { live, endzustand } = ergebnis.wert;
  if (!live) ausgabe.melde("deploy_gescheitert", { status: endzustand });
  return { live, offen: false };
}

export function eindeutigAbgelehnt(status) {
  return status >= HTTP_ABGELEHNT_AB && status < HTTP_SERVERFEHLER_AB;
}

function deploysAus(daten) {
  return daten.map((eintrag) => eintrag?.deploy).filter((deploy) => DEPLOY_ID.test(deploy?.id ?? ""));
}

function unfertig({ status }) {
  return status !== LIVE && !ROTE_ENDZUSTAENDE.has(status);
}

function laeuftNachRollback(deploys) {
  const laufend = deploys.find(({ status }) => status === LIVE)?.commit?.id;
  const gelungen = ({ status, trigger }) => trigger === ROLLBACK && (status === LIVE || status === ABGELOEST);
  return deploys.some((deploy) => gelungen(deploy) && deploy.commit?.id === laufend);
}

export async function dienstFrei({ ausgabe }, { name, render }) {
  const { status, daten } = await render.liste();
  if (status !== HTTP_OK) {
    ausgabe.melde("abbruch_http", { schritt: "deploy_liste", http: status });
    return null;
  }
  if (!Array.isArray(daten)) {
    ausgabe.melde("abbruch", { schritt: "deploy_liste" });
    return null;
  }
  const deploys = deploysAus(daten);
  const laufend = deploys.find(unfertig);
  if (laufend === undefined) {
    return { name, render, zurueckgerollt: laeuftNachRollback(deploys), bekannt: new Set(deploys.map(({ id }) => id)) };
  }
  ausgabe.melde("rot_deploy_laeuft", { dienst: name, status: statusWort(laufend.status) });
  return null;
}

async function neuenDeploySuchen({ render, ausgabe, uhr, takte }, { dienst, commit, bekannt, start }) {
  const ergebnis = await abwarten({ uhr, ...takte.status, start }, async () => {
    const { status, daten } = await render.liste();
    if (status !== HTTP_OK || !Array.isArray(daten)) return undefined;
    const eigener = (deploy) => deploy.trigger === API && deploy.commit?.id === commit && !bekannt.has(deploy.id);
    return deploysAus(daten).find(eigener)?.id;
  });
  if (!ergebnis.schutzgrenze) return ergebnis.wert;
  schutzgrenzeMelden(ausgabe, { schritt: "deploy_suche", ergebnis });
  ausgabe.melde("deploy_unauffindbar", { dienst, commit });
  return null;
}

async function deployBeauftragen(kontext, { dienst, commit, bekannt, start }) {
  const { status, daten } = await kontext.render.ausloesen(commit);
  kontext.ausgabe.melde("deploy_beauftragt", { dienst, commit, http: status });
  if (eindeutigAbgelehnt(status)) {
    kontext.ausgabe.melde("abbruch_http", { schritt: "deploy_auftrag", http: status });
    return { ausgang: AUSGANG.gescheitert };
  }
  if (status === HTTP_ANGELEGT && DEPLOY_ID.test(daten?.id ?? "")) return { id: daten.id };
  const id = await neuenDeploySuchen(kontext, { dienst, commit, bekannt, start });
  return id === null ? { ausgang: AUSGANG.offen } : { id };
}

async function deployAbbrechen({ render, ausgabe }, { id, dienst, commit }) {
  const { status, daten } = await render.abbrechen(id);
  ausgabe.melde("deploy_abgebrochen", { id, http: status });
  if (status === HTTP_OK && daten?.status === ABGEBROCHEN) return AUSGANG.gescheitert;
  ausgabe.melde("abbruch_nicht_angenommen", { dienst, commit });
  return AUSGANG.offen;
}

export async function dienstAusrollen(rahmen, { name: dienst, render, bekannt }, commit) {
  const kontext = { ...rahmen, render };
  const start = kontext.uhr.jetzt();
  const { id, ausgang } = await deployBeauftragen(kontext, { dienst, commit, bekannt, start });
  if (id === undefined) return ausgang;
  const { live, offen } = await deployEndeAbwarten(kontext, { id, start });
  if (offen) return deployAbbrechen(kontext, { id, dienst, commit });
  return live ? AUSGANG.live : AUSGANG.gescheitert;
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

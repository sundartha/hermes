import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { DATENBANK_ID } from "./render-metriken.js";
import { COMMIT } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_UNBEKANNT = 404;
const EIN_TAG_MS = 86_400_000;
const JE_KUNDE_GLEICHZEITIG = 2;
const PLATZ_BEDARF = 60;
const RESERVE = 10;
export const ART_GRENZEN = "grenzen";
export const ART_SKALIEREN = "skalieren";
export const INSTANZ_A = "srv-last-a";
export const INSTANZ_B = "srv-last-b";
export const ZWEI_INSTANZEN = [INSTANZ_A, INSTANZ_B];
export const PRODUKTION = Object.freeze({ MAX_CALLS_PER_HOUR: 20, PER_TARGET_WINDOW_MS: EIN_TAG_MS, MINUTEN_STARTER: [20, 25, 30] });
export const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
export const JE_ZIEL = 3;
export const WIRKSAM = Object.freeze({
  ...PRODUKTION,
  [ZIEL_GRENZE]: JE_ZIEL,
  AUSGEHEND_JE_KUNDE: JE_KUNDE_GLEICHZEITIG,
  MINUTEN_PLUS: [61],
  MINUTEN_PRO: [121],
  FRISTEN_TAKT_MS: 14_000,
  RATE_LIMIT_PER_MIN: 5001,
  LOGIN_RATE_LIMIT_PER_MIN: 3001,
  ELEVENLABS_PLAETZE: PLATZ_BEDARF + RESERVE,
  ELEVENLABS_PLAETZE_RESERVE: RESERVE,
  TELNYX_PLAETZE: PLATZ_BEDARF + RESERVE + 1,
  TELNYX_PLAETZE_RESERVE: RESERVE + 1,
});
export const SOLL_OHNE_GRENZEN = Object.freeze({
  MINUTEN_STARTER: [200],
  MAX_CALLS_PER_HOUR: 60,
  LOGIN_RATE_LIMIT_PER_MIN: 1000,
  RATE_LIMIT_PER_MIN: 20_000,
});
const OHNE_SOLL = Object.freeze({ PER_TARGET_WINDOW_MS: 3_600_001, ELEVENLABS_PLAETZE: 6, ELEVENLABS_PLAETZE_RESERVE: 2 });

const json = (wert, { status = HTTP_OK, headers = {} } = {}) => new Response(JSON.stringify(wert), { status, headers: { "content-type": "application/json", ...headers } });

export const instanzenDerArt = (art) => ([ART_GRENZEN, ART_SKALIEREN].includes(art) ? ZWEI_INSTANZEN : [INSTANZ_A]);
export const werteDerArt = (art) => (art === ART_GRENZEN ? WIRKSAM : { ...WIRKSAM, ...OHNE_SOLL, ...SOLL_OHNE_GRENZEN });

export function statusAntwort({ art, commit = COMMIT, instanz = INSTANZ_A, grenzen = werteDerArt(art), anrufe = "attrappe", status = HTTP_OK, datenbank = true } = {}) {
  return json({ datenbank, commit, instanz: instanz ?? undefined, grenzen }, { status, headers: anrufe === null ? {} : { "x-hermes-anrufe": anrufe } });
}

export const STAGING_STAND = Object.freeze({ serverPlan: "0.5c-512mb", datenbankPlan: "basic-1gb" });

export function gestellt(fall, koerper) {
  if (fall === "keine Antwort") throw new TypeError("fetch failed");
  return json(fall?.koerper ?? koerper, { status: fall?.status });
}

export const laufend = (anzahl) => Array.from({ length: anzahl }, (_, nummer) => ({ id: `${STAGING_DIENST}-render-${nummer}`, createdAt: "2026-12-26T00:00:00Z", status: "RUNNING" }));

export function renderAntwort(adresse, { art, dienst = {}, details = {}, datenbank, instanzen = laufend(instanzenDerArt(art).length), instanzenAntwort = () => json(instanzen) } = {}) {
  const { pathname } = new URL(adresse);
  if (pathname.endsWith(`/services/${STAGING_DIENST}`)) {
    return json({ id: STAGING_DIENST, name: "hermes-staging", ownerId: "tea-erfunden", autoDeployTrigger: "off", serviceDetails: { url: STAGING_ADRESSE, plan: STAGING_STAND.serverPlan, numInstances: instanzenDerArt(art).length, ...details }, ...dienst });
  }
  if (pathname.endsWith(`/postgres/${DATENBANK_ID}`)) return gestellt(datenbank, { id: DATENBANK_ID, name: "hermes-staging-db", plan: STAGING_STAND.datenbankPlan });
  if (pathname.endsWith(`/services/${STAGING_DIENST}/instances`)) return instanzenAntwort();
  if (pathname.endsWith(`/services/${STAGING_DIENST}/autoscaling`)) return json({});
  return json({ message: "not found" }, { status: HTTP_UNBEKANNT });
}

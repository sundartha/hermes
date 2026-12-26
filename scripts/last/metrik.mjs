import { fehlercode } from "../anruf-probe/wiederholung.mjs";
import { abbruch, STAGING_DIENST } from "./ziel.mjs";

const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const MS_JE_S = 1000;
const MIN_FENSTER_S = 180;
const FENSTER_LUFT_S = 30;
const ENDWERT_FENSTER_S = 120;

const vonStaging = (name) => `${name}{instance=~"${STAGING_DIENST}-.+"}`;

export function fensterSeit(beginnMs, jetztMs) {
  return Math.max(MIN_FENSTER_S, Math.ceil((jetztMs - beginnMs) / MS_JE_S) + FENSTER_LUFT_S);
}

async function frageWennGemeldet({ abfrage, adresse, token }, ausdruck) {
  const url = new URL(`${adresse}/api/v1/query`);
  url.searchParams.set("query", ausdruck);
  const optionen = { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) };
  const antwort = await abfrage(url.href, optionen).catch((fehler) => abbruch(`metrik_nicht_erreichbar (${fehlercode(fehler)})`));
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => ({})) : {};
  const reihen = koerper?.data?.result;
  if (Array.isArray(reihen) && reihen.length === 0) return null;
  const wert = Number(reihen?.[0]?.value?.[1]);
  return Number.isFinite(wert) ? wert : abbruch("metrik_unlesbar");
}

async function frage(zugang, ausdruck) {
  return (await frageWennGemeldet(zugang, ausdruck)) ?? abbruch("metrik_unlesbar");
}

const hoechstwert = (name, fensterS) => `max_over_time(max(${vonStaging(name)})[${fensterS}s:])`;

export function leseHoechstwert(zugang, name, fensterS) {
  return frage(zugang, hoechstwert(name, fensterS));
}

export function leseHoechstwertWennGemeldet(zugang, name, fensterS) {
  return frageWennGemeldet(zugang, hoechstwert(name, fensterS));
}

export function leseEndwertWennGemeldet(zugang, name) {
  return frageWennGemeldet(zugang, `max(last_over_time(${vonStaging(name)}[${ENDWERT_FENSTER_S}s]))`);
}

export function leseZunahme(zugang, name, fensterS) {
  return frage(zugang, `sum(increase(${vonStaging(name)}[${fensterS}s]))`);
}

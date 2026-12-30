import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { rohwerteSafety } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { anrufProfil, GRENZ_INSTANZEN, GRENZ_PLATZ_BEDARF, SKALIERUNG } from "./arten.mjs";
import { abbruch } from "./ziel.mjs";

const BLUEPRINT = new URL("../../render.yaml", import.meta.url);
const BLUEPRINT_STAGING = new URL("../../render-staging.yaml", import.meta.url);
const DIENST_STAGING = "hermes-staging";
const ANBIETER = Object.freeze(["ELEVENLABS", "TELNYX"]);
const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
const NICHT_GENANNT = "nicht genannt";

const SOLL_OHNE_GRENZEN = Object.freeze({
  instanzen: 1,
  werte: Object.freeze({ MINUTEN_STARTER: 200, MAX_CALLS_PER_HOUR: 60, LOGIN_RATE_LIMIT_PER_MIN: 1000, RATE_LIMIT_PER_MIN: 20_000 }),
  regeln: () => [],
});

const SOLL_SKALIEREN = Object.freeze({ ...SOLL_OHNE_GRENZEN, instanzen: SKALIERUNG.serverMindestens });

export const ABSCHALTFRIST_LASTMODUS_MS = 25_000;
const NUR_AM_DIENST = Object.freeze({
  SHUTDOWN_DRAIN_TIMEOUT_MS: ABSCHALTFRIST_LASTMODUS_MS,
  LLM_PROVIDER: "anthropic",
  LLM_MODEL: "claude-haiku-4-5",
  PRECALL_BRIEFING_MODEL: "claude-sonnet-5",
  RETENTION_DAYS: 0,
});
const ZIEL_GRENZE_LASTMODUS = 3;
const NORMAL_INSTANZEN = 1;

const zahl = (wert) => (Number.isFinite(wert) ? wert : undefined);
const nurZahlen = (wert) => [wert].flat().every(Number.isFinite);
const genannt = (wert) => (nurZahlen(wert) && String(wert)) || NICHT_GENANNT;

function produktionsWerte() {
  const einstellungen = parse(readFileSync(BLUEPRINT, "utf8")).services.flatMap((dienst) => dienst.envVars ?? []);
  const env = Object.fromEntries(einstellungen.map(({ key, value }) => [key, value]));
  const umgebung = umgebungMit([], env);
  const { maxCallsPerHour, perTargetWindowMs } = rohwerteSafety(env, umgebung);
  return {
    MAX_CALLS_PER_HOUR: maxCallsPerHour,
    PER_TARGET_WINDOW_MS: perTargetWindowMs,
    MINUTEN_STARTER: minutenJeTarif(env, umgebung).starter.minuten,
  };
}

function zielGrenzeAbweichung(grenzwerte, stundenlimit) {
  const zielGrenze = zahl(grenzwerte[ZIEL_GRENZE]);
  if (zielGrenze > 0 && zielGrenze < stundenlimit) return [];
  return [`${ZIEL_GRENZE} ist ${genannt(zielGrenze)}, soll über 0 und unter ${stundenlimit} liegen`];
}

function fristenTaktAbweichung({ FRISTEN_TAKT_MS }) {
  return zahl(FRISTEN_TAKT_MS) > 0 ? [] : [`FRISTEN_TAKT_MS ist ${genannt(FRISTEN_TAKT_MS)}, soll über 0 liegen`];
}

function plaetzeAbweichungen(grenzwerte) {
  return ANBIETER.flatMap((anbieter) => {
    const plaetze = zahl(grenzwerte[`${anbieter}_PLAETZE`]);
    const reserve = zahl(grenzwerte[`${anbieter}_PLAETZE_RESERVE`]);
    if (plaetze - reserve >= GRENZ_PLATZ_BEDARF) return [];
    return [`${anbieter}_PLAETZE ist ${genannt(plaetze)} bei Reserve ${genannt(reserve)}, soll abzüglich Reserve mindestens ${GRENZ_PLATZ_BEDARF} sein`];
  });
}

function sollGrenzen() {
  const werte = produktionsWerte();
  return {
    instanzen: GRENZ_INSTANZEN,
    werte,
    regeln: (grenzwerte) => [
      ...zielGrenzeAbweichung(grenzwerte, werte.MAX_CALLS_PER_HOUR),
      ...fristenTaktAbweichung(grenzwerte),
      ...plaetzeAbweichungen(grenzwerte),
    ],
  };
}

export function sollDerArt(art) {
  const { grenzen, skalieren } = anrufProfil(art);
  if (grenzen) return sollGrenzen();
  return skalieren ? SOLL_SKALIEREN : SOLL_OHNE_GRENZEN;
}

function lastwerteAmDienst({ werte }) {
  const alle = { ...SOLL_OHNE_GRENZEN.werte, ...werte, ...NUR_AM_DIENST };
  return Object.fromEntries(Object.entries(alle).map(([name, wert]) => [name, String(wert)]));
}

const grenzwerteAmDienst = () => ({ ...lastwerteAmDienst(sollGrenzen()), [ZIEL_GRENZE]: String(ZIEL_GRENZE_LASTMODUS) });

function normalwertAmDienst(eintraege, name) {
  const eintrag = eintraege.find(({ key }) => key === name);
  if (eintrag === undefined) return undefined;
  if (eintrag.value === undefined || eintrag.value === null) {
    abbruch("normalwert_fehlt", `${name} steht in render-staging.yaml ohne Wert und ließe sich nach dem Lasttest nicht zurückstellen. Den Wert dort eintragen.`);
  }
  return String(eintrag.value);
}

function normalwerteAmDienst() {
  const { envVars } = parse(readFileSync(BLUEPRINT_STAGING, "utf8")).services.find(({ name }) => name === DIENST_STAGING);
  const namen = Object.keys(grenzwerteAmDienst());
  return Object.fromEntries(namen.map((name) => [name, normalwertAmDienst(envVars, name)]));
}

function modusAmDienst(instanzen, werte) {
  const meldbar = Object.entries(werte).filter(([name, wert]) => wert !== undefined && !Object.hasOwn(NUR_AM_DIENST, name));
  return { instanzen, werte, gemeldet: Object.fromEntries(meldbar) };
}

export function normalmodusAmDienst() {
  return modusAmDienst(NORMAL_INSTANZEN, normalwerteAmDienst());
}

export function lastmodusAmDienst(art) {
  const soll = sollDerArt(art);
  const lastwerte = anrufProfil(art).grenzen ? grenzwerteAmDienst() : lastwerteAmDienst(soll);
  return modusAmDienst(soll.instanzen, { ...normalwerteAmDienst(), ...lastwerte });
}

export function abweichendeWerte(werte, gemeldet) {
  return Object.entries(werte).filter(([name, soll]) => genannt(gemeldet?.[name]) !== String(soll));
}

export function abweichungenVomSoll({ werte, regeln }, gemeldet) {
  const grenzwerte = gemeldet ?? {};
  return [...abweichendeWerte(werte, grenzwerte).map(([name, wert]) => `${name} ist ${genannt(grenzwerte[name])}, soll ${wert}`), ...regeln(grenzwerte)];
}

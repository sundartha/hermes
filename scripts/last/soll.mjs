import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { rohwerteSafety } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { anrufProfil, GRENZ_INSTANZEN, GRENZ_PLATZ_BEDARF } from "./arten.mjs";

const BLUEPRINT = new URL("../../render.yaml", import.meta.url);
const ANBIETER = Object.freeze(["ELEVENLABS", "TELNYX"]);
const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
const NICHT_GENANNT = "nicht genannt";

const SOLL_OHNE_GRENZEN = Object.freeze({
  instanzen: 1,
  werte: Object.freeze({ MINUTEN_STARTER: 200, MAX_CALLS_PER_HOUR: 60, LOGIN_RATE_LIMIT_PER_MIN: 1000, RATE_LIMIT_PER_MIN: 20_000 }),
  regeln: () => [],
});

const zahl = (wert) => (Number.isFinite(wert) ? wert : undefined);
const genannt = (wert) => zahl(wert) ?? NICHT_GENANNT;

function produktionsWerte() {
  const einstellungen = parse(readFileSync(BLUEPRINT, "utf8")).services.flatMap((dienst) => dienst.envVars ?? []);
  const env = Object.fromEntries(einstellungen.map(({ key, value }) => [key, value]));
  const umgebung = umgebungMit([], env);
  const { maxCallsPerHour, perTargetWindowMs } = rohwerteSafety(env, umgebung);
  return {
    MAX_CALLS_PER_HOUR: maxCallsPerHour,
    PER_TARGET_WINDOW_MS: perTargetWindowMs,
    MINUTEN_STARTER: minutenJeTarif(env, umgebung).starter,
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
  return anrufProfil(art).grenzen ? sollGrenzen() : SOLL_OHNE_GRENZEN;
}

export function abweichungenVomSoll({ instanzen, werte, regeln }, gemeldet) {
  const grenzwerte = gemeldet ?? {};
  const falsch = Object.entries({ ...werte, SERVER_INSTANCES: instanzen }).filter(([name, soll]) => grenzwerte[name] !== soll);
  return [...falsch.map(([name, soll]) => `${name} ist ${genannt(grenzwerte[name])}, soll ${soll}`), ...regeln(grenzwerte)];
}

export const STUFEN = Object.freeze({
  S1: Object.freeze({ kunden: 1000, anrufe: 50 }),
  S2: Object.freeze({ kunden: 10000, anrufe: 50 }),
  S3: Object.freeze({ kunden: 100000, anrufe: 5 }),
});

const MS_JE_SEKUNDE = 1000;
export const GESPRAECH_MS_HOECHSTENS = 2000;
export const STATUS_TAKT_S = 0.5;
export const ANRUFLISTE_TAKT_S = 4;
const ANRUF_RESERVE_S = 7;
export const ANRUF_DAUER_S = Math.ceil(GESPRAECH_MS_HOECHSTENS / MS_JE_SEKUNDE + ANRUFLISTE_TAKT_S + STATUS_TAKT_S) + ANRUF_RESERVE_S;
export const KUNDE_GRUNDDAUER_S = 60;
export const GLEICHZEITIG = 50;
const LAUFZEIT_TEIL_MIN = 300;
const SEKUNDEN_JE_MINUTE = 60;
export const LAUFZEIT_TEIL_S = LAUFZEIT_TEIL_MIN * SEKUNDEN_JE_MINUTE;
export const JOB_FRIST_MIN = 350;

export function dauerJeKunde(stufe) {
  return KUNDE_GRUNDDAUER_S + STUFEN[stufe].anrufe * ANRUF_DAUER_S;
}

export function bedarfJeKunde(stufe) {
  const { anrufe } = STUFEN[stufe];
  return { anrufeJeStunde: anrufe, minuten: anrufe };
}

export function kundenJeTeil(stufe) {
  return GLEICHZEITIG * Math.floor(LAUFZEIT_TEIL_S / dauerJeKunde(stufe));
}

export function vorigeStufe(stufe) {
  const namen = Object.keys(STUFEN);
  return namen[namen.indexOf(stufe) - 1];
}

export function sollAnrufe(stufe, kundenVorher) {
  const { kunden, anrufe } = STUFEN[stufe];
  const anrufeVorher = STUFEN[vorigeStufe(stufe)]?.anrufe ?? 0;
  return kundenVorher * anrufeVorher + (kunden - kundenVorher) * anrufe;
}

export function teileVon(stufe, kundenVorher = 0, nummerAb = kundenVorher) {
  const { kunden } = STUFEN[stufe];
  const jeTeil = kundenJeTeil(stufe);
  const teile = [];
  for (let angelegt = kundenVorher; angelegt < kunden; angelegt += jeTeil) {
    teile.push({ teil: teile.length, kundenAb: nummerAb + angelegt - kundenVorher, kunden: Math.min(jeTeil, kunden - angelegt) });
  }
  return teile;
}

export function szenarioFuer({ kunden }) {
  return {
    executor: "shared-iterations",
    iterations: kunden,
    vus: Math.min(GLEICHZEITIG, kunden),
    maxDuration: `${LAUFZEIT_TEIL_S}s`,
    exec: "bestandskunde",
  };
}

const GIGABYTE_BYTES = 1_000_000_000;
const STAGING_SPEICHER_GB = 5;
export const STAGING_SPEICHER_BYTES = STAGING_SPEICHER_GB * GIGABYTE_BYTES;
const GROESSE_GRENZE_PROZENT = 80;
const PROZENT = 100;
export const GROESSE_GRENZE_BYTES = (STAGING_SPEICHER_BYTES / PROZENT) * GROESSE_GRENZE_PROZENT;

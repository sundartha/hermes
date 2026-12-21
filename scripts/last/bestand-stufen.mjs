export const STUFEN = Object.freeze({
  S1: Object.freeze({ kunden: 1000, anrufe: 50 }),
  S2: Object.freeze({ kunden: 10_000, anrufe: 50 }),
  S3: Object.freeze({ kunden: 100_000, anrufe: 5 }),
});

export const GESPRAECH_MS_HOECHSTENS = 2000;
export const ANRUF_DAUER_S = 8;
export const KUNDE_GRUNDDAUER_S = 60;
export const GLEICHZEITIG = 50;
const LAUFZEIT_TEIL_MIN = 300;
const SEKUNDEN_JE_MINUTE = 60;
export const LAUFZEIT_TEIL_S = LAUFZEIT_TEIL_MIN * SEKUNDEN_JE_MINUTE;
export const JOB_FRIST_MIN = 350;

export function dauerJeKunde(stufe) {
  return KUNDE_GRUNDDAUER_S + STUFEN[stufe].anrufe * ANRUF_DAUER_S;
}

export function kundenJeTeil(stufe) {
  return Math.floor((GLEICHZEITIG * LAUFZEIT_TEIL_S) / dauerJeKunde(stufe));
}

export function teileVon(stufe) {
  const { kunden } = STUFEN[stufe];
  const jeTeil = kundenJeTeil(stufe);
  const teile = [];
  for (let kundenAb = 0; kundenAb < kunden; kundenAb += jeTeil) {
    teile.push({ teil: teile.length, kundenAb, kunden: Math.min(jeTeil, kunden - kundenAb) });
  }
  return teile;
}

export function szenarioFuer({ stufe, teil }) {
  const { kunden } = teileVon(stufe)[teil];
  return {
    executor: "shared-iterations",
    iterations: kunden,
    vus: Math.min(GLEICHZEITIG, kunden),
    maxDuration: `${LAUFZEIT_TEIL_S}s`,
    exec: "bestandskunde",
  };
}

const ZWEI_KURZE_WOERTER = /(?<=\s)(?!.{9})(\S+)\s(\S{0,6}[.!?])$/u;
const GESCHUETZTES_LEERZEICHEN = "\u00a0";

export function kurzesSatzendeVerbinden(text) {
  return text.replace(ZWEI_KURZE_WOERTER, `$1${GESCHUETZTES_LEERZEICHEN}$2`);
}

const ZWEI_LETZTE_WOERTER = /(\S+) (\S+)$/u;
const WEICHE_TRENNSTELLE = "\u00ad";
const KURZES_WORT = 5;
const UNTRENNBAR_HOECHSTENS = 9;
const ohneSatzzeichen = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");

export function letztesKurzesWortAnbinden(text) {
  return text.replace(ZWEI_LETZTE_WOERTER, (ende, davor, letztes) => {
    const kurz = ohneSatzzeichen(letztes);
    const untrennbar = `${ohneSatzzeichen(davor.split(WEICHE_TRENNSTELLE).at(-1))} ${kurz}`;
    if (kurz.length > KURZES_WORT || untrennbar.length > UNTRENNBAR_HOECHSTENS) return ende;
    return `${davor}${GESCHUETZTES_LEERZEICHEN}${letztes.replaceAll(WEICHE_TRENNSTELLE, "")}`;
  });
}

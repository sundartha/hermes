const ZWEI_KURZE_WOERTER = /(?<=\s)(?!.{9})(\S+)\s(\S{0,6}[.!?])$/u;
const GESCHUETZTES_LEERZEICHEN = "\u00a0";
const WEICHE_TRENNSTELLE = "\u00ad";
const LETZTE_WOERTER = /([^\s\u00ad-]+)\s+(\S+)$/u;
const LAENGSTES_KURZES_WORT = 5;
const LAENGSTES_STUECK_OHNE_LUECKE = 9;

export function kurzesSatzendeVerbinden(text) {
  return text.replace(ZWEI_KURZE_WOERTER, `$1${GESCHUETZTES_LEERZEICHEN}$2`);
}

const buchstaben = (wort) => wort.match(/[\p{L}\d]/gu)?.length ?? 0;

export function kurzesLetztesWortHalten(text) {
  return text.replace(LETZTE_WOERTER, (schluss, davor, letztes) => {
    const laenge = buchstaben(letztes);
    if (laenge > LAENGSTES_KURZES_WORT || buchstaben(davor) + 1 + laenge > LAENGSTES_STUECK_OHNE_LUECKE) return schluss;
    return davor + GESCHUETZTES_LEERZEICHEN + letztes.replaceAll(WEICHE_TRENNSTELLE, "");
  });
}

const ZWEI_KURZE_WOERTER = /(?<=\s)(?!.{15})(\S+)\s(\S{0,6}[.!?])$/u;
const LANGES_LETZTES_WORT = /\s\S{12,}[.!?]$/u;
const GESCHUETZTES_LEERZEICHEN = "\u00a0";

export function kurzesSatzendeVerbinden(text) {
  return text.replace(ZWEI_KURZE_WOERTER, `$1${GESCHUETZTES_LEERZEICHEN}$2`);
}

export function endetMitLangemWort(text) {
  return LANGES_LETZTES_WORT.test(text);
}

const ZWEI_KURZE_WOERTER = /(?<=\s)(?!.{9})(\S+)\s(\S{0,6}[.!?])$/u;
const GESCHUETZTES_LEERZEICHEN = "\u00a0";

export function kurzesSatzendeVerbinden(text) {
  return text.replace(ZWEI_KURZE_WOERTER, `$1${GESCHUETZTES_LEERZEICHEN}$2`);
}

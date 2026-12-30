import { once } from "node:events";
import { env } from "node:process";

const SPRUNG_SCHLUESSEL = "SERVER_UHR_SPRUNG_MS";
const NUR_DATE_NOW_SCHLUESSEL = "SERVER_UHR_NUR_DATE_NOW";
const SPRUNG_SIGNAL = "SIGUSR2";
const NACH_HOECHSTDAUER_MS = 7_300_000;
const MS_JE_SEKUNDE = 1000;
const MELDUNG = "[test-uhr] versatz_s=";
const GEMELDETE_VERSAETZE = /\[test-uhr\] versatz_s=([\d.]+)\n/g;
const EREIGNIS_AENDERUNG = "aenderung";
const ECHTE_UHR = Date;

function stelleServerUhrAuf(sprungMs, nurDateNow) {
  let versatz = 0;
  class VorgestelltesDatum extends ECHTE_UHR {
    constructor(...eingabe) {
      super(...(eingabe.length === 0 && !nurDateNow ? [ECHTE_UHR.now() + versatz] : eingabe));
    }

    static now() {
      return ECHTE_UHR.now() + versatz;
    }
  }
  globalThis.Date = VorgestelltesDatum;
  process.on(SPRUNG_SIGNAL, () => {
    versatz += sprungMs;
    process.stdout.write(`${MELDUNG}${versatz / MS_JE_SEKUNDE}\n`);
  });
}

if (env[SPRUNG_SCHLUESSEL] !== undefined) {
  stelleServerUhrAuf(Number(env[SPRUNG_SCHLUESSEL]), env[NUR_DATE_NOW_SCHLUESSEL] !== undefined);
}

export const serverUhrUmgebung = (sprungMs = NACH_HOECHSTDAUER_MS, { nurDateNow = false } = {}) => ({
  [SPRUNG_SCHLUESSEL]: String(sprungMs),
  ...(nurDateNow && { [NUR_DATE_NOW_SCHLUESSEL]: "1" }),
  NODE_OPTIONS: `--import=${import.meta.url}`,
});

export function serverUhrVersatzMs(srv) {
  const letzteMeldung = [...srv.stdout.matchAll(GEMELDETE_VERSAETZE)].at(-1);
  return Math.round(Number(letzteMeldung?.[1] ?? 0) * MS_JE_SEKUNDE);
}

export async function stelleServerUhrVor(srv) {
  const vorher = serverUhrVersatzMs(srv);
  srv.child.kill(SPRUNG_SIGNAL);
  while (serverUhrVersatzMs(srv) === vorher) await once(srv.ereignisse, EREIGNIS_AENDERUNG);
}

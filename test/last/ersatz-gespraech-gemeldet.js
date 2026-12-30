import { signaturkopf } from "../anrufe/elevenlabs-meldung-senden.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { leseAnfragen } from "../gemeinsam/nachbau.js";
import { nowSeconds } from "../helpers.js";

const MELDUNGEN_PFAD = "/webhooks/elevenlabs/meldungen";
const GESPRAECH_VORSATZ = "/v1/convai/conversations/";
const SIGNATUR_GILT_S = 1_800;

export const gespraechsmeldungen = (empfaenger) => empfaenger.meldungen().filter(({ pfad }) => pfad === MELDUNGEN_PFAD);

export function elevenLabsSignaturGueltig({ kopf, roh }) {
  const signatur = kopf["elevenlabs-signature"];
  const zeit = Number(/^t=(\d+),/.exec(signatur ?? "")?.[1]);
  return Math.abs(nowSeconds() - zeit) < SIGNATUR_GILT_S && signatur === signaturkopf(roh, { jetztS: zeit });
}

export async function gespraechsabrufe(ersatz) {
  const anfragen = await leseAnfragen(ersatz);
  return anfragen.filter(({ methode, pfad }) => methode === "GET" && pfad.startsWith(GESPRAECH_VORSATZ)).length;
}

export function wartendAufMeldung(t, durchleitung, lauf) {
  const gemeldet = () => durchleitung.meldungen().map(({ pfad, status }) => `${pfad} ${status}`).join(", ") || "nichts";
  return warteAuf(() => `Ergebnis aus dem Gespräch, das an ${MELDUNGEN_PFAD} gemeldet wird, bisher kam bei Hermes an: ${gemeldet()}`, lauf, t.signal);
}

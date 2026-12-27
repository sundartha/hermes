import { clearIntent, intentStorage, readFreshIntent, saveIntent } from "../../lib/intent-storage.js";

export const ANGEKUENDIGT = "angekuendigt";
const EINRICHTUNG = "setup_intent";
const GEMERKTE_EINRICHTUNG = "hermes.neuesZahlungsmittel";
const ANGABEN_DER_RUECKKEHR = [EINRICHTUNG, "setup_intent_client_secret", "redirect_status", ANGEKUENDIGT];

export function adresseOhneRueckkehr() {
  const adresse = new URL(location.href);
  for (const angabe of ANGABEN_DER_RUECKKEHR) adresse.searchParams.delete(angabe);
  return adresse;
}

export const kommtVomZahlungsdienst = () => new URLSearchParams(location.search).has(EINRICHTUNG);

export function nimmEinrichtungAusDerAdresse() {
  const angaben = new URLSearchParams(location.search);
  const setupIntentId = angaben.get(EINRICHTUNG);
  if (!setupIntentId) return null;
  history.replaceState(history.state, "", adresseOhneRueckkehr());
  return { setupIntentId, announcedCents: Number(angaben.get(ANGEKUENDIGT)) };
}

export function merkeEinrichtung({ setupIntentId, announcedCents }) {
  saveIntent(intentStorage(), GEMERKTE_EINRICHTUNG, { now: Date.now(), setupIntentId, announcedCents });
}

export const gemerkteEinrichtung = () => readFreshIntent(intentStorage(), GEMERKTE_EINRICHTUNG, Date.now());
export const vergissEinrichtung = () => clearIntent(intentStorage(), GEMERKTE_EINRICHTUNG);

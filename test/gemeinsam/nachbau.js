import assert from "node:assert/strict";

import { starteErsatz, ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import { ERSATZ_ZUGANG_TESTWERT } from "./erfundene-geheimnisse.js";

const HTTP_OK = 200;
const BESTELLUNGEN_PFAD = "/ersatz/bestellungen";
const ANFRAGEN_PFAD = "/ersatz/anfragen";

export const sendeBestellung = (ersatz, bestellung, kopf = ZUGANGS_KOPF) =>
  ersatz.hole(BESTELLUNGEN_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(bestellung) });

export const frageMitschrift = (ersatz, weg = {}, kopf = ZUGANGS_KOPF) => ersatz.hole(`${ANFRAGEN_PFAD}?${new URLSearchParams(weg)}`, { headers: kopf });

export async function bestelle(ersatz, bestellung) {
  const antwort = await sendeBestellung(ersatz, bestellung);
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Nachbau nimmt die Bestellung ${JSON.stringify(bestellung)} an, bekam: ${text}`);
  return JSON.parse(text).id;
}

export async function leseAnfragen(ersatz, weg) {
  const antwort = await frageMitschrift(ersatz, weg);
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Nachbau zeigt die Anfragen zu ${JSON.stringify(weg ?? "allen Wegen")}, bekam: ${text}`);
  return JSON.parse(text);
}

const umgebungFuerHermes = (url) => ({
  ANTHROPIC_BASE_URL: url,
  BREVO_API_BASE: url,
  ELEVENLABS_API_BASE: url,
  EXA_API_BASE: url,
  STRIPE_API_BASE: url,
  TELNYX_API_BASE: url,
  WORKOS_API_BASE: url,
  ELEVENLABS_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
});

export async function starteNachbau(t, umgebung = {}) {
  const ersatz = await starteErsatz(t, umgebung, { mitschrift: "an" });
  return {
    ...ersatz,
    umgebungFuerHermes: umgebungFuerHermes(ersatz.url),
    bestelle: (bestellung) => bestelle(ersatz, bestellung),
    anfragen: (weg) => leseAnfragen(ersatz, weg),
  };
}

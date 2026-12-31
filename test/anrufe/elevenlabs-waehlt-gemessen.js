import assert from "node:assert/strict";

import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, neuesZiel, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

export const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

export async function starteGemessen(t, { env, ...angaben } = {}) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...messwerteUmgebung(empfaenger), ...env }, ...angaben });
  return { ...hermes, empfaenger };
}

export async function messungAbJetzt(t, { empfaenger }, strecke) {
  const vorher = await wartezeitenBisJetzt(t, empfaenger, strecke);
  return async () => {
    const jetzt = await wartezeitenBisJetzt(t, empfaenger, strecke);
    return { werte: jetzt.werte - vorher.werte, sekunden: jetzt.sekunden - vorher.sekunden };
  };
}

export async function beauftragt({ srv }, ziel = neuesZiel()) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === koerper.callId);
}

export const melde = ({ srv, signer }, { id, to: an }, angaben) =>
  stelleMeldungZu(srv, leitungsmeldung(signer, { leitung: `leitung_${id}`, von: EIGENE_NUMMER, an, ...angaben }));

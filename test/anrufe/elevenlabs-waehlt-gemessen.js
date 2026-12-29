import assert from "node:assert/strict";

import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { uhrStellen } from "../helpers/test-uhr.js";
import { nowSeconds } from "../helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const MS_JE_S = 1_000;

export const ZIEL = "+4915112997488";
export const ANDERES_ZIEL = "+4915112997489";

export const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

export async function starteGemessen(t, { env, ...angaben } = {}) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...messwerteUmgebung(empfaenger), ...env }, ...angaben });
  const jetztMs = nowSeconds() * MS_JE_S;
  await uhrStellen(hermes.srv, new Date(jetztMs).toISOString());
  return { ...hermes, jetztMs, gemessen: (strecke) => wartezeitenBisJetzt(t, empfaenger, strecke) };
}

export async function beauftragt({ srv }, ziel = ZIEL) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === koerper.callId);
}

export const melde = ({ srv, signer }, { to: an }, angaben) =>
  stelleMeldungZu(srv, leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an, ...angaben }));

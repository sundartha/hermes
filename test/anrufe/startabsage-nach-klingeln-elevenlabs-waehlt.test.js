import assert from "node:assert/strict";
import { test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { ENDET_BESETZT, kundeSieht, LAEUFT, sendeMeldung, signaturkopf, startGescheitertImGespraech } from "./elevenlabs-meldung-senden.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { BESETZT, leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997499";

async function gewaehlterAnruf(t) {
  const { srv, signer } = await starteHermes(t, { env: { ...NEUER_WEG, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS } });
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));

  const telnyxMeldet = async (typ, ursache) => {
    const meldung = leitungsmeldung(signer, { typ, leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ursache });
    assert.equal(await stelleMeldungZu(srv, meldung), 200, `Antwort an Telnyx auf ${typ}`);
  };
  const elevenLabsMeldetBesetzt = async () => {
    const rohtext = JSON.stringify(startGescheitertImGespraech("conv_1"));
    assert.equal((await sendeMeldung(srv, rohtext, signaturkopf(rohtext))).status, 200, "Antwort an ElevenLabs");
  };
  return { telnyxMeldet, elevenLabsMeldetBesetzt, sicht: () => kundeSieht(srv, koerper.callId) };
}

test("Hat Telnyx das Klingeln gemeldet und ElevenLabs meldet danach „besetzt“, endet der Anruf sofort als besetzt", ZEITGRENZE, async (t) => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf(t);
  await telnyxMeldet("call.initiated");

  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Melden erst ElevenLabs und dann Telnyx „besetzt“, endet der Anruf einmal, und der Kunde bekommt eine Benachrichtigung", ZEITGRENZE, async (t) => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf(t);
  await telnyxMeldet("call.initiated");

  await elevenLabsMeldetBesetzt();
  await telnyxMeldet("call.hangup", BESETZT);

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Melden erst Telnyx und dann ElevenLabs „besetzt“, endet der Anruf einmal, und der Kunde bekommt eine Benachrichtigung", ZEITGRENZE, async (t) => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf(t);
  await telnyxMeldet("call.initiated");

  await telnyxMeldet("call.hangup", BESETZT);
  assert.deepEqual(await sicht(), ENDET_BESETZT, "nach der Meldung von Telnyx");
  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Hat der Angerufene schon abgehoben, läuft das Gespräch trotz einer Startabsage von ElevenLabs weiter", ZEITGRENZE, async (t) => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf(t);
  await telnyxMeldet("call.answered");

  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), LAEUFT);
});

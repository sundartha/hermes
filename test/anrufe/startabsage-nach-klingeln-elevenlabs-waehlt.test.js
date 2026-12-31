import assert from "node:assert/strict";
import { before, test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { ENDET_BESETZT, kundeSieht, LAEUFT, sendeMeldung, signaturkopf, startGescheitertImGespraech } from "./elevenlabs-meldung-senden.js";
import { starteGeteiltesHermes } from "./elevenlabs-waehlt-geteilt.js";
import { BESETZT } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 120_000 };

let geteilt;
before(async (t) => {
  geteilt = await starteGeteiltesHermes(t, { kennung: "absage_9974", faelle: 4, env: { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS } });
});

async function gewaehlterAnruf() {
  const fall = await geteilt.naechsterFall();
  const callId = await fall.starteAngenommen();

  const telnyxMeldet = async (typ, ursache) => {
    assert.equal(await fall.melde({ typ, ursache }), 200, `Antwort an Telnyx auf ${typ}`);
  };
  const elevenLabsMeldetBesetzt = async () => {
    const rohtext = JSON.stringify(startGescheitertImGespraech(fall.gespraech));
    assert.equal((await sendeMeldung(fall.srv, rohtext, signaturkopf(rohtext))).status, 200, "Antwort an ElevenLabs");
  };
  return { telnyxMeldet, elevenLabsMeldetBesetzt, sicht: () => kundeSieht(fall.srv, callId, fall.kunde.kopf) };
}

test("Hat Telnyx das Klingeln gemeldet und ElevenLabs meldet danach „besetzt“, endet der Anruf sofort als besetzt", ZEITGRENZE, async () => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf();
  await telnyxMeldet("call.initiated");

  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Melden erst ElevenLabs und dann Telnyx „besetzt“, endet der Anruf einmal, und der Kunde bekommt eine Benachrichtigung", ZEITGRENZE, async () => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf();
  await telnyxMeldet("call.initiated");

  await elevenLabsMeldetBesetzt();
  await telnyxMeldet("call.hangup", BESETZT);

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Melden erst Telnyx und dann ElevenLabs „besetzt“, endet der Anruf einmal, und der Kunde bekommt eine Benachrichtigung", ZEITGRENZE, async () => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf();
  await telnyxMeldet("call.initiated");

  await telnyxMeldet("call.hangup", BESETZT);
  assert.deepEqual(await sicht(), ENDET_BESETZT, "nach der Meldung von Telnyx");
  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), ENDET_BESETZT);
});

test("Hat der Angerufene schon abgehoben, läuft das Gespräch trotz einer Startabsage von ElevenLabs weiter", ZEITGRENZE, async () => {
  const { telnyxMeldet, elevenLabsMeldetBesetzt, sicht } = await gewaehlterAnruf();
  await telnyxMeldet("call.answered");

  await elevenLabsMeldetBesetzt();

  assert.deepEqual(await sicht(), LAEUFT);
});

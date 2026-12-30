import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elInboundInitSpawnEnv, initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, postTelnyxIncoming, seedState } from "../helpers.js";
import { ABGEWIESEN, HANDY_UMGEBUNG, anmeldenAls, bestaetige, fensterOeffnen, rufeAn } from "../helpers/handy-verbinden.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const AGENT_ID = "agent_bestaetigte_nummer";
const HANDY = "+4915112345678";

const mandanten = vorspannMandanten({
  kennung: "bestaetigt",
  anzahl: 3,
  angaben: { firstName: "Jonas", ownerName: "Jonas Beispiel", country: "DE" },
});

let hermes;
before(async () => {
  hermes = await starteHermesAufTestdatenbank({
    env: { ...elInboundInitSpawnEnv(AGENT_ID), ...mandanten.env, ...HANDY_UMGEBUNG, ALLOWED_COUNTRY_CODES: "+49" },
    seed: seedState(mandanten.saat),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv'", werte: [] }],
  });
}, GRENZE);
after(() => hermes?.stop());

async function kundeNachKlickUndAnruf() {
  const kunde = mandanten.naechster();
  const cookie = await anmeldenAls(hermes.sql, kunde.id);
  await fensterOeffnen(hermes, cookie);
  assert.equal(await rufeAn(hermes, { von: HANDY, an: kunde.e164 }), ABGEWIESEN, "der Anruf nach dem Klick dient nur dem Verbinden");
  return { ...kunde, cookie };
}

async function kundeMitBestaetigtemHandy() {
  const kunde = await kundeNachKlickUndAnruf();
  const { status, text } = await bestaetige(hermes, kunde.cookie, { privateNumber: HANDY });
  assert.equal(status, HTTP_OK, `das OK speichert die Nummer: ${text}`);
  return kunde;
}

async function ersterSatzBeimAnrufAn(t, kunde, to) {
  const antwort = await abrufMitFrist(`${hermes.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...kunde.kopf },
    body: JSON.stringify({
      to,
      objective: "Termin vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
      language: "de",
    }),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
  const inhalt = await initInhaltAufTestdatenbank(hermes, { callId: koerper.callId, agentId: AGENT_ID, signal: t.signal });
  return inhalt.dynamic_variables.eroeffnung_gesagt;
}

async function ersterSatzFuerAnrufer({ von, an, kennung }) {
  const eingang = await postTelnyxIncoming(hermes, { callSid: `CA-${kennung}`, from: von, to: an });
  const texml = await eingang.text();
  assert.equal(eingang.status, HTTP_OK, texml);
  const bindung = texml.match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))?.[1];
  assert.ok(bindung, `der Anruf geht an den Sprachagenten: ${texml}`);
  const init = await abrufMitFrist(`${hermes.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      ...initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId: `conv_${kennung}` }),
      called_number: an,
    }),
  });
  const text = await init.text();
  assert.equal(init.status, HTTP_OK, text);
  const { agent } = JSON.parse(text).conversation_config_override;
  return agent.first_message;
}

test("Lässt ein Kunde sein per Anruf und OK verbundenes Handy anrufen, spricht Hermes ihn direkt an und sagt, dass eine KI spricht", GRENZE, async (t) => {
  const kunde = await kundeMitBestaetigtemHandy();

  assert.equal(
    await ersterSatzBeimAnrufAn(t, kunde, HANDY),
    "Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Termin vereinbaren.",
  );
});

test("Ruft ein Kunde mit seinem per Anruf und OK verbundenen Handy Hermes an, begrüßt Hermes ihn als Kunden und sagt, dass eine KI spricht", GRENZE, async () => {
  const kunde = await kundeMitBestaetigtemHandy();

  assert.equal(
    await ersterSatzFuerAnrufer({ von: HANDY, an: kunde.e164, kennung: "bestaetigt" }),
    "Hey, it's Hermes, your AI assistant. How can I help you?",
  );
});

test("Fehlt nach dem Anruf zum Verbinden das OK, bleibt der Anrufer nach Ablauf des Fensters ein Fremder und hört den Hinweis auf die Transkription", GRENZE, async () => {
  const kunde = await kundeNachKlickUndAnruf();
  await hermes.sql("UPDATE tenant SET handy_fenster_bis = now() - interval '1 second' WHERE id = $1", [kunde.id]);

  assert.equal(
    await ersterSatzFuerAnrufer({ von: HANDY, an: kunde.e164, kennung: "ohne-ok" }),
    "Hello, this is Jonas Beispiel's AI assistant. This call is transcribed and summarised. How can I help?",
  );
});

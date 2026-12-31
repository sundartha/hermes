import assert from "node:assert/strict";
import { test } from "node:test";

import { BEGRUESSUNG_BESTAND, begruessungAus, drittEroeffnung } from "../../src/i18n/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const { de: DEUTSCH, fr: FRANZOESISCH } = BEGRUESSUNG_BESTAND.vorbefuellt;
const ENGLISCH = null;

for (const { fall, texte, vorname, anlass, satz } of [
  {
    fall: "deutsch, mit Vornamen",
    texte: DEUTSCH,
    vorname: "Max",
    anlass: "Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren.",
    satz: "Hallo, hier ist Hermes. Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.",
  },
  {
    fall: "deutsch, ohne Vornamen",
    texte: DEUTSCH,
    vorname: "",
    anlass: "Es geht um Folgendes: Termin vereinbaren.",
    satz: "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  },
  {
    fall: "deutsch, Anlass mit zwei Ausrufezeichen am Ende",
    texte: DEUTSCH,
    vorname: "Max",
    anlass: "Es geht um Folgendes: Termin vereinbaren!!",
    satz: "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.",
  },
  {
    fall: "englisch, mit Vornamen",
    texte: ENGLISCH,
    vorname: "Max",
    anlass: "I am calling to book a men's haircut for Saturday morning.",
    satz: "Hello, this is Hermes. I am calling to book a men's haircut for Saturday morning – I am the AI assistant of Max Mustermann, and I will summarise this conversation for Max.",
  },
  {
    fall: "englisch, ohne Vornamen",
    texte: ENGLISCH,
    vorname: "",
    anlass: "I am calling to book a men's haircut for Saturday morning.",
    satz: "Hello, this is Hermes. I am calling to book a men's haircut for Saturday morning – I am the AI assistant of Max Mustermann, and I will summarise this conversation for the person I represent.",
  },
  {
    fall: "französisch, mit Vornamen",
    texte: FRANZOESISCH,
    vorname: "Max",
    anlass: "J'appelle pour prendre rendez-vous pour une coupe homme samedi matin.",
    satz: "Bonjour, ici Hermes. J'appelle pour prendre rendez-vous pour une coupe homme samedi matin – je suis l'assistant IA de Max Mustermann, et je résume cette conversation pour Max.",
  },
  {
    fall: "französisch, ohne Vornamen",
    texte: FRANZOESISCH,
    vorname: "",
    anlass: "J'appelle pour prendre rendez-vous pour une coupe homme samedi matin.",
    satz: "Bonjour, ici Hermes. J'appelle pour prendre rendez-vous pour une coupe homme samedi matin – je suis l'assistant IA de Max Mustermann, et je résume cette conversation pour mon mandant.",
  },
])
  test(`Ein Dritter hört im ersten Satz den Anlass, dass eine KI anruft, in wessen Auftrag und für wen sie zusammenfasst: ${fall}`, () => {
    const { text } = drittEroeffnung(begruessungAus(texte), { ownerName: "Max Mustermann", firstName: vorname, reason: anlass });
    assert.equal(text, satz);
  });

test("Steht im Vornamen des Kunden ein Platzhalter, spricht Hermes ihn nicht aus, sondern sagt „meinen Auftraggeber“", GRENZE, async (t) => {
  const mandanten = vorspannMandanten({ kennung: "eroeffnung", anzahl: 1, angaben: { ownerName: "Jonas Beispiel", firstName: "{{x}}" } });
  const srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
  t.after(() => srv.stop());
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mandanten.naechster().kopf },
    body: JSON.stringify({ to: "+4915112345678", objective: "Termin vereinbaren", opening_sentence: "Es geht um einen Termin.", language: "de" }),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
  const { dynamic_variables: gesprochen } = await initInhaltAufTestdatenbank(srv, { callId: koerper.callId, signal: t.signal });
  assert.equal(
    gesprochen.eroeffnung_gesagt,
    "Hallo, hier ist Hermes. Es geht um einen Termin – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  );
});

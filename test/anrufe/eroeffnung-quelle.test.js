import assert from "node:assert/strict";
import test from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;

const EL_WEG = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

const FAELLE = [
  {
    sprache: "de",
    ziel: "+4915112345678",
    auftrag: "Termin vereinbaren",
    anlass: "es geht um Folgendes: Termin vereinbaren.",
    anschluss: "Es geht um Folgendes: Termin vereinbaren. Bitte sprechen Sie.",
    mitVorname:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
    ohneVorname:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  },
  {
    sprache: "en",
    ziel: "+447700900123",
    auftrag: "arrange an appointment",
    anlass: "here's what I'm calling about: arrange an appointment.",
    anschluss: "Here's what I'm calling about: arrange an appointment. Please go ahead.",
    mitVorname:
      "Hello, this is Hermes. Here's what I'm calling about: arrange an appointment – I am the AI assistant of Jonas Beispiel, and I will summarise this conversation for Jonas.",
    ohneVorname:
      "Hello, this is Hermes. Here's what I'm calling about: arrange an appointment – I am the AI assistant of Jonas Beispiel, and I will summarise this conversation for the person I represent.",
  },
  {
    sprache: "fr",
    ziel: "+33612345678",
    auftrag: "prendre rendez-vous",
    anlass: "voici l'objet de mon appel : prendre rendez-vous.",
    anschluss: "Voici l'objet de mon appel : prendre rendez-vous. Je vous écoute.",
    mitVorname:
      "Bonjour, ici Hermes. Voici l'objet de mon appel : prendre rendez-vous – je suis l'assistant IA de Jonas Beispiel, et je résume cette conversation pour Jonas.",
    ohneVorname:
      "Bonjour, ici Hermes. Voici l'objet de mon appel : prendre rendez-vous – je suis l'assistant IA de Jonas Beispiel, et je résume cette conversation pour mon mandant.",
  },
];

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function starteMitGespeicherterSprache(optionen, sprache) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, sprache]);
    assert.equal(rows.length, 1, `Einstellung ${sprache} ist fuer ${BOOTSTRAP_TENANT_ID} gespeichert`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

async function anrufstart({ sprache, ziel, auftrag }, firstName) {
  const srv = await starteMitGespeicherterSprache({
    env: { ...EL_WEG },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER, ...(firstName ? { firstName } : {}) }],
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  }, sprache);
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: ziel, objective: auftrag, opening_sentence: satzAusAuftrag(auftrag, sprache), language: sprache }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    assert.ok(srv.vorspannAttrappe.pfade.includes("/v2/calls"));
    return await initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
  } finally {
    await srv.stop();
  }
}

for (const fall of FAELLE) {
  test(`Eroeffnung an Dritte (${fall.sprache}): Anlass, Hermes mit Auftraggeber, Zusammenfassung fuer den Vornamen`, async () => {
    const daten = await anrufstart(fall, "");
    assert.equal(daten.dynamic_variables.eroeffnung_gesagt, fall.mitVorname);
    assert.equal(daten.dynamic_variables.opening_line, fall.anlass);
    assert.equal(daten.conversation_config_override.agent.first_message, fall.anschluss);
  });

  test(`Eroeffnung an Dritte (${fall.sprache}): ein Vorname mit Platzhalter wird nicht gesprochen, der Satz faellt auf den Auftraggeber zurueck`, async () => {
    const daten = await anrufstart(fall, "{{x}}");
    assert.equal(daten.dynamic_variables.eroeffnung_gesagt, fall.ohneVorname);
  });
}

test("Eroeffnung an Dritte: mehrere Schlusszeichen des Anlasses werden vor dem Gedankenstrich alle entfernt", async () => {
  const daten = await anrufstart({ sprache: "de", ziel: "+4915112345678", auftrag: "Termin vereinbaren!!" }, "");
  assert.equal(
    daten.dynamic_variables.eroeffnung_gesagt,
    "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
  );
});

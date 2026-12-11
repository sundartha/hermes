import assert from "node:assert/strict";
import test from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const MAX_WOERTER_BEGRUESSUNG = 8;

const EL_WEG = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  OWNER_SELF_CALL_ENABLED: "true",
});

const FAELLE = [
  {
    sprache: "de",
    ende: " Bitte sprechen Sie.",
    nummer: "+491713920012",
    auftrag: "Ich möchte dir die Ergebnisse der Analyse sagen.",
    satz: "Ich möchte dir die Ergebnisse der Analyse sagen.",
    begruessung: "Hey, hier ist Hermes, dein KI-Assistent.",
    erwartet: "Hey, hier ist Hermes, dein KI-Assistent. Ich möchte dir die Ergebnisse der Analyse sagen.",
  },
  {
    sprache: "de",
    ende: " Bitte sprechen Sie.",
    nummer: "+491713920012",
    auftrag: "Ergebnisse der Analyse mitteilen",
    satz: "Es geht um Folgendes: Ergebnisse der Analyse mitteilen.",
    begruessung: "Hey, hier ist Hermes, dein KI-Assistent.",
    erwartet: "Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Ergebnisse der Analyse mitteilen.",
  },
  {
    sprache: "en",
    anrufsprache: "en",
    ende: " Please go ahead.",
    nummer: "+447700900123",
    auftrag: "I want to tell you the results of the analysis.",
    satz: "I want to tell you the results of the analysis.",
    begruessung: "Hey, it's Hermes, your AI assistant.",
    erwartet: "Hey, it's Hermes, your AI assistant. I want to tell you the results of the analysis.",
  },
  {
    sprache: "fr",
    anrufsprache: "fr",
    ende: " Je vous écoute.",
    nummer: "+33612345678",
    auftrag: "je voudrais te dire les résultats de l'analyse.",
    satz: "je voudrais te dire les résultats de l'analyse.",
    begruessung: "Salut, c'est Hermes, ton assistant IA.",
    erwartet: "Salut, c'est Hermes, ton assistant IA. je voudrais te dire les résultats de l'analyse.",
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

async function ausgehenderAnruf({ sprache, nummer, auftrag, satz, anrufsprache, vorname = OWNER_TEST_FIRST_NAME }) {
  const srv = await starteMitGespeicherterSprache({
    env: { ...EL_WEG, OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER, firstName: vorname, privateNumber: nummer },
      ],
    }),
  }, sprache);
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: nummer, objective: auftrag, opening_sentence: satz, language: anrufsprache }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    const { callId } = JSON.parse(antwort);
    return await initInhaltAufPglite(srv, { callId });
  } finally {
    await srv.stop();
  }
}

for (const fall of FAELLE) {
  test(`4394-1: Anruf mit Auftrag an den Besitzer gibt kurze Begruessung und den Anlass, ohne Frage (${fall.sprache}: ${fall.auftrag})`, async () => {
    const daten = await ausgehenderAnruf(fall);
    const erster = daten.dynamic_variables.eroeffnung_gesagt;
    const anschluss = daten.conversation_config_override.agent.first_message;
    assert.ok(anschluss.endsWith(fall.ende), anschluss);
    assert.ok(anschluss.toLowerCase().includes(fall.auftrag.replace(/\.$/, "").toLowerCase()), anschluss);
    assert.equal(erster, fall.erwartet);
    assert.equal(erster.includes("?"), false);
    assert.equal(daten.dynamic_variables.eroeffnung, "");
  });
}

test("4394-2: die Begruessung vor dem Anlass ist hoechstens acht Woerter lang und nennt die KI", async () => {
  const [fall] = FAELLE;
  const daten = await ausgehenderAnruf(fall);
  const erster = daten.dynamic_variables.eroeffnung_gesagt;
  assert.equal(
    daten.conversation_config_override.agent.first_message,
    "Ich möchte dir die Ergebnisse der Analyse sagen. Bitte sprechen Sie.",
  );
  assert.ok(erster.startsWith(`${fall.begruessung} `));
  assert.ok(fall.begruessung.split(/\s+/).length <= MAX_WOERTER_BEGRUESSUNG);
  assert.ok(fall.begruessung.includes("KI-Assistent"));
});

test("4394-3: ohne Vornamen entfaellt die Besitzer-Begruessung, der Anruf bleibt bei der Offenlegung", async () => {
  const [fall] = FAELLE;
  const daten = await ausgehenderAnruf({ ...fall, vorname: "{{vorname}}" });
  const erster = daten.dynamic_variables.eroeffnung_gesagt ?? daten.dynamic_variables.eroeffnung;
  assert.equal(
    daten.conversation_config_override.agent.first_message,
    "Ich möchte dir die Ergebnisse der Analyse sagen. Bitte sprechen Sie.",
  );
  assert.equal(erster.startsWith("Hey"), false);
  assert.ok(erster.includes("KI-Assistent"), erster);
});

test("4394-4: weicht die Gespraechssprache von der Offenlegungssprache ab, spricht die erste Ansage nur eine Sprache", async () => {
  const daten = await ausgehenderAnruf({
    sprache: "en",
    nummer: "+491713920012",
    auftrag: "Ergebnisse der Analyse mitteilen",
    satz: "Es geht um Folgendes: Ergebnisse der Analyse mitteilen.",
  });
  const erster = daten.dynamic_variables.eroeffnung_gesagt;
  const anschluss = daten.conversation_config_override.agent.first_message;
  assert.equal(anschluss, "Es geht um Folgendes: Ergebnisse der Analyse mitteilen. Bitte sprechen Sie.");
  assert.equal(anschluss.includes("Please go ahead"), false);
  assert.equal(
    erster,
    "Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Ergebnisse der Analyse mitteilen.",
  );
  assert.equal(erster.includes("calling about"), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInitiationResponse, elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { agentKonfig, rendern } from "../helpers/el-vorlage-variablen.mjs";
import { pinCallMitZeile, pinConfig, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const HEUTIGE_METHODE = "telnyx_outbound_el_convai";
const ELEVENLABS_WAEHLT = "telnyx_outbound_el_waehlt";

const VORAB_GESPROCHEN = "Hallo, hier ist Hermes. Passt es am Montag?";

const HINWEIS_STAGING = 'You have already said: "Hallo, hier ist Hermes. Passt es am Montag?" Carry on from there, in that language.';
const HINWEIS_PRODUKTION = `The other party has already heard this greeting, spoken for you: "Hallo, hier ist Hermes. Passt es am Montag?"
So never open with a greeting, their name or "this is Hermes", and do not give the reason for the call again. Start with the substance, for example "Two quick things: first, ...". If the greeting asked a question, respond to the answer.
If they stay silent after the greeting, go on yourself: tell them what your task says, or wait if the greeting asked a question.`;

const HINWEIS_STAGING_OHNE_SATZ = 'You have already said: "" Carry on from there, in that language.';
const HINWEIS_PRODUKTION_OHNE_SATZ = `The other party has already heard this greeting, spoken for you: ""
So never open with a greeting, their name or "this is Hermes", and do not give the reason for the call again. Start with the substance, for example "Two quick things: first, ...". If the greeting asked a question, respond to the answer.
If they stay silent after the greeting, go on yourself: tell them what your task says, or wait if the greeting asked a question.`;

function konfigurationIn(umgebung) {
  const config = pinConfig();
  config.voice.elevenLabsOutbound.environment = umgebung;
  return config;
}

const variablenAusgehend = ({ umgebung, kostenprofil, eroeffnungGesagt }) =>
  sendeAnrufstart({
    makeElevenLabsOutbound,
    consultAllowedForCall: () => false,
    config: konfigurationIn(umgebung),
    call: { ...pinCallMitZeile(), costProfile: kostenprofil },
    eroeffnungGesagt,
  });

const variablenEingehend = (umgebung) =>
  buildInitiationResponse({
    kunde: { ownerName: "Jonas Beispiel", firstName: "Jonas", timezone: null },
    config: konfigurationIn(umgebung),
    call: { id: "call_eingehend", tenantId: "tenant-pin", language: "de" },
    jetzt: () => new Date("2026-12-29T10:00:00Z"),
  }).dynamic_variables;

for (const [umgebung, hinweis] of [
  ["staging", HINWEIS_STAGING],
  ["production", HINWEIS_PRODUKTION],
]) {
  test(`${umgebung}: Hat Hermes die Begrüßung vor dem Gespräch abgespielt, bekommt der Agent in begruessung_hinweis den Hinweis seines Prompts mit genau diesem Satz`, async () => {
    const variablen = await variablenAusgehend({ umgebung, kostenprofil: HEUTIGE_METHODE, eroeffnungGesagt: VORAB_GESPROCHEN });

    assert.equal(variablen.begruessung_hinweis, hinweis);
  });
}

for (const umgebung of ["staging", "production"]) {
  test(`${umgebung}: Wählt ElevenLabs den Anruf, spricht der Agent die Begrüßung selbst, und begruessung_hinweis ist leer`, async () => {
    const variablen = await variablenAusgehend({ umgebung, kostenprofil: ELEVENLABS_WAEHLT });

    assert.equal(variablen.begruessung_hinweis, "");
  });
}

for (const [umgebung, hinweis] of [
  ["staging", HINWEIS_STAGING_OHNE_SATZ],
  ["production", HINWEIS_PRODUKTION_OHNE_SATZ],
]) {
  test(`${umgebung}: Bei einem eingehenden Anruf trägt begruessung_hinweis denselben Hinweis wie der heutige Prompt, ohne Satz zwischen den Anführungszeichen`, () => {
    assert.equal(variablenEingehend(umgebung).begruessung_hinweis, hinweis);
  });
}

const fertigerPrompt = (datei, variablen) => rendern(agentKonfig(datei).agent.prompt.prompt, variablen);
const letzterAbsatz = (prompt) => prompt.split("\n\n").at(-1);

test("staging.json: Wählt ElevenLabs den Anruf, steht im fertigen Prompt nichts von einer schon gesagten Begrüßung", async () => {
  const variablen = await variablenAusgehend({ umgebung: "staging", kostenprofil: ELEVENLABS_WAEHLT });

  assert.doesNotMatch(fertigerPrompt("staging.json", variablen), /You have already said|Carry on from there/);
});

test("staging.json: Hat Hermes die Begrüßung vor dem Gespräch abgespielt, endet der fertige Prompt mit dem Hinweis auf genau diesen Satz", async () => {
  const variablen = await variablenAusgehend({ umgebung: "staging", kostenprofil: HEUTIGE_METHODE, eroeffnungGesagt: VORAB_GESPROCHEN });

  assert.equal(letzterAbsatz(fertigerPrompt("staging.json", variablen)), HINWEIS_STAGING);
});

test("staging.json: Bei einem eingehenden Anruf endet der fertige Prompt wie bisher mit dem Hinweis ohne Satz zwischen den Anführungszeichen", () => {
  assert.equal(letzterAbsatz(fertigerPrompt("staging.json", variablenEingehend("staging"))), HINWEIS_STAGING_OHNE_SATZ);
});

const NEUE_PERSON = "Only when a new person comes on the line, tell them once who you are and why you are calling.";
const absatzZurNeuenPerson = (prompt) => prompt.split("\n\n").find((absatz) => absatz.includes(NEUE_PERSON));

test("produktion.json: Wählt ElevenLabs den Anruf, steht im fertigen Prompt nichts von einer schon gehörten Begrüßung", async () => {
  const variablen = await variablenAusgehend({ umgebung: "production", kostenprofil: ELEVENLABS_WAEHLT });

  assert.doesNotMatch(
    fertigerPrompt("produktion.json", variablen),
    /already heard this greeting|never open with a greeting|silent after the greeting/,
  );
});

test("produktion.json: Wählt ElevenLabs den Anruf, soll sich der Agent einer neu hinzukommenden Person weiter vorstellen", async () => {
  const variablen = await variablenAusgehend({ umgebung: "production", kostenprofil: ELEVENLABS_WAEHLT });

  assert.ok(fertigerPrompt("produktion.json", variablen).includes(NEUE_PERSON), `Im fertigen Prompt fehlt: ${NEUE_PERSON}`);
});

test("produktion.json: Hat Hermes die Begrüßung vor dem Gespräch abgespielt, steht im fertigen Prompt der Hinweis auf genau diesen Satz, direkt vor der Regel für neue Personen", async () => {
  const variablen = await variablenAusgehend({ umgebung: "production", kostenprofil: HEUTIGE_METHODE, eroeffnungGesagt: VORAB_GESPROCHEN });

  assert.equal(absatzZurNeuenPerson(fertigerPrompt("produktion.json", variablen)), `${HINWEIS_PRODUKTION}\n${NEUE_PERSON}`);
});

test("produktion.json: Bei einem eingehenden Anruf steht im fertigen Prompt wie bisher der Hinweis ohne Satz zwischen den Anführungszeichen, direkt vor der Regel für neue Personen", () => {
  assert.equal(
    absatzZurNeuenPerson(fertigerPrompt("produktion.json", variablenEingehend("production"))),
    `${HINWEIS_PRODUKTION_OHNE_SATZ}\n${NEUE_PERSON}`,
  );
});

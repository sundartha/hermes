import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInitiationResponse, elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { agentKonfig, rendern } from "../helpers/el-vorlage-variablen.mjs";
import { pinCallMitZeile, pinConfig, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const HERMES_SPIELT_BEGRUESSUNG = "telnyx_outbound_el_convai";
const ELEVENLABS_WAEHLT = "telnyx_outbound_el_waehlt";

const VORAB_GESPROCHEN = "Hallo, hier ist Hermes. Passt es am Montag?";
const NEUE_PERSON = "Only when a new person comes on the line, tell them once who you are and why you are calling.";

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

const nachGespielterBegruessung = (umgebung) =>
  variablenAusgehend({ umgebung, kostenprofil: HERMES_SPIELT_BEGRUESSUNG, eroeffnungGesagt: VORAB_GESPROCHEN });

const variablenEingehend = (umgebung) =>
  buildInitiationResponse({
    kunde: { ownerName: "Jonas Beispiel", firstName: "Jonas", timezone: "Europe/Berlin" },
    config: konfigurationIn(umgebung),
    call: { id: "anruf-1", tenantId: "mandant-1", status: "active", language: "de", callerIsOwner: false },
    jetzt: () => new Date("2026-03-12T10:00:00.000Z"),
  }).dynamic_variables;

const fertigerPrompt = (datei, variablen) => rendern(agentKonfig(datei).agent.prompt.prompt, variablen);

for (const { umgebung, datei } of [
  { umgebung: "staging", datei: "staging.json" },
  { umgebung: "production", datei: "produktion.json" },
]) {
  test(`${umgebung}: Hat Hermes die Begrüßung vor dem Gespräch abgespielt, steht im fertigen Prompt des Agenten genau dieser Satz`, async () => {
    const prompt = fertigerPrompt(datei, await nachGespielterBegruessung(umgebung));

    assert.ok(prompt.includes(`"${VORAB_GESPROCHEN}"`), `Im fertigen Prompt fehlt „${VORAB_GESPROCHEN}“:\n${prompt}`);
  });

  test(`${umgebung}: Wählt ElevenLabs den Anruf, spricht der Agent die Begrüßung selbst, und sein fertiger Prompt sagt nichts von einer schon gesagten`, async () => {
    const [hinweisAufGesagtes] = (await nachGespielterBegruessung(umgebung)).begruessung_hinweis.split(VORAB_GESPROCHEN);

    const variablen = await variablenAusgehend({ umgebung, kostenprofil: ELEVENLABS_WAEHLT });

    assert.equal(variablen.begruessung_hinweis, "");
    const prompt = fertigerPrompt(datei, variablen);
    assert.ok(!prompt.includes(hinweisAufGesagtes), `Im fertigen Prompt steht „${hinweisAufGesagtes}“:\n${prompt}`);
  });

  test(`${umgebung}: Nimmt Hermes einen Anruf an, spricht der Agent die Begrüßung selbst, und sein fertiger Prompt sagt nichts von einer schon gesagten`, async () => {
    const [hinweisAufGesagtes] = (await nachGespielterBegruessung(umgebung)).begruessung_hinweis.split(VORAB_GESPROCHEN);

    const variablen = variablenEingehend(umgebung);

    assert.equal(variablen.begruessung_hinweis, "");
    const prompt = fertigerPrompt(datei, variablen);
    assert.ok(!prompt.includes(hinweisAufGesagtes), `Im fertigen Prompt steht „${hinweisAufGesagtes}“:\n${prompt}`);
  });
}

test("production: Wählt ElevenLabs den Anruf, soll sich der Agent einer neu hinzukommenden Person weiter vorstellen", async () => {
  const variablen = await variablenAusgehend({ umgebung: "production", kostenprofil: ELEVENLABS_WAEHLT });

  assert.ok(fertigerPrompt("produktion.json", variablen).includes(NEUE_PERSON), `Im fertigen Prompt fehlt: ${NEUE_PERSON}`);
});

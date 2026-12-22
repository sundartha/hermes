import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { env } from "node:process";
import { test } from "node:test";

import { AUSTAUSCH_DATEI_VARIABLE, TTS_AUSTAUSCH_VARIABLE } from "../gemeinsam/vorlage-tts-austausch.mjs";

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const STAGING_DATEI = "agent_configs/staging.json";
const PRODUKTION_DATEI = "agent_configs/produktion.json";
const NUR_STAGING_TTS = Object.freeze({ model_id: "eleven_v3", stability: 0.31, similarity_boost: 0.42, speed: 0.9 });

env[AUSTAUSCH_DATEI_VARIABLE] = "staging.json";
env[TTS_AUSTAUSCH_VARIABLE] = JSON.stringify(NUR_STAGING_TTS);

const { config } = await import("../../src/config.ts");
const agentStimme = await import("../../src/conversation/agent-stimme.ts");

const lies = (rel) => JSON.parse(readFileSync(new URL(`../../elevenlabs/${rel}`, import.meta.url), "utf8"));
const ZUORDNUNG = lies("agents.json");

function sollKonfiguration(datei) {
  const konfiguration = lies(datei).conversation_config;
  if (datei === STAGING_DATEI) Object.assign(konfiguration.tts, NUR_STAGING_TTS);
  return konfiguration;
}

const FAELLE = Object.freeze([
  { name: "Staging-ID", agentId: STAGING_ID, datei: STAGING_DATEI },
  { name: "Produktions-ID", agentId: PRODUKTION_ID, datei: PRODUKTION_DATEI },
  { name: "leere ID", agentId: "", datei: STAGING_DATEI },
  { name: "unbekannte ID", agentId: "agent_unbekannt", datei: STAGING_DATEI },
]);

async function mitAgentId(agentId, lauf) {
  const ausgehend = config.voice.elevenLabsOutbound;
  const vorher = ausgehend.agentId;
  ausgehend.agentId = agentId;
  try {
    return await lauf();
  } finally {
    ausgehend.agentId = vorher;
  }
}

test("Messwerkzeug: in diesem Lauf traegt nur staging.json eine andere Stimme als produktion.json", () => {
  const staging = sollKonfiguration(STAGING_DATEI).tts;
  const produktion = sollKonfiguration(PRODUKTION_DATEI).tts;
  for (const feld of Object.keys(NUR_STAGING_TTS)) {
    assert.notEqual(staging[feld], produktion[feld], feld);
  }
});

test("Zuordnung Agent-ID zu Agent-Datei kommt aus elevenlabs/agents.json, unbekannt oder leer heisst staging.json", () => {
  for (const { name, agentId, datei } of FAELLE) {
    assert.equal(agentStimme.agentDateiFuer(agentId, ZUORDNUNG), datei, name);
  }
});

test("Zuordnung Agent-ID zu Agent-Datei folgt der uebergebenen Zuordnung, nicht einer Liste im Code", () => {
  const eigene = { agents: [{ config: "agent_configs/andere.json", id: "agent_andere" }] };
  assert.equal(agentStimme.agentDateiFuer("agent_andere", eigene), "agent_configs/andere.json");
  assert.equal(agentStimme.agentDateiFuer(PRODUKTION_ID, eigene), STAGING_DATEI);
});

test("Hermes liest die Konfiguration aus der Datei seines eigenen Agenten, ohne Umhuellung agent", async () => {
  for (const { name, agentId, datei } of FAELLE) {
    const konfiguration = await mitAgentId(agentId, () => agentStimme.vorlagenKonfiguration());
    assert.deepEqual(konfiguration, sollKonfiguration(datei), name);
  }
});

test("Klammer-Pruefung: das TTS-Modell kommt aus der Datei des eigenen Agenten", async () => {
  for (const { name, agentId, datei } of FAELLE) {
    const modell = await mitAgentId(agentId, () => agentStimme.agentTtsModell());
    assert.equal(modell, sollKonfiguration(datei).tts.model_id, name);
  }
});

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";

import { AGENT_DATEIEN, WERKZEUG_NAMEN, ZUORDNUNG_PFAD, agentDateiPfad, agentKonfig, ladeAgentDatei, ladeWerkzeug } from "../helpers/el-vorlage-variablen.mjs";

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const CLI_EINRUECKUNG = 4;
const ERWARTETE_ZUORDNUNG = {
  agents: [
    { config: "agent_configs/staging.json", id: STAGING_ID },
    { config: "agent_configs/produktion.json", id: PRODUKTION_ID },
  ],
};
const ERWARTETE_NAMEN = { "staging.json": "Hermes Staging", "produktion.json": "Hermes" };
const OBERSTE_SCHLUESSEL = ["conversation_config", "name", "platform_settings"];

const ERSTE_REGEL = [
  "FIRST RULE - YOUR FIRST SENTENCE (this rule applies only when the quoted greeting below is not empty):",
  'You join a call that is already running. Before you joined the line, the other party already heard this greeting spoken for you: "{{eroeffnung_gesagt}}". So you have ALREADY greeted them and ALREADY said who you are, and the reason for the call has already been said.',
  'Your first sentence must NOT contain any greeting or introduction: no "Hey", "Hi", "Hello", "Hallo", "Servus", no name of the person you are calling, no "this is Hermes", "Hermes here", "hier Hermes", "hier ist Hermes", "da bin ich". Do not repeat or rephrase the reason for the call either. Start directly with the substance of your task.',
  'Wrong first sentence: "Hey Antonio, hier Hermes. Zwei kurze Meldungen für dich: ..."',
  'Wrong first sentence: "Hallo Antonio, da bin ich schon. Ich hab zwei Nachrichten für dich ..."',
  'Right first sentence: "Zwei kurze Meldungen: Erstens, ..."',
  "If the quoted greeting above is empty, ignore this rule and greet normally as described further below.",
].join("\n");
const WERKZEUGE_STILL =
  "TOOLS ARE SILENT: Everything you write is spoken out loud to the other party. Use your tools (get_consult, look_up, language_detection, end_call, voicemail_detection, play_keypad_touch_tone) ONLY through the tool-calling interface - never write a tool call as text, never write angle brackets or XML such as <invoke ...> or <parameter ...>, and never say a tool name or the reason for a tool call out loud.";
const PROMPT_ANFANG = `${ERSTE_REGEL}\n\n${WERKZEUGE_STILL}\n\nPERSONA:`;
const SPRACHWECHSEL_NEU =
  "When the other party asks you to speak another language, switch to it right away. Do not switch only because a short reply seems to be in another language.";
const SPRACHWECHSEL_ALT = "ask once, briefly and in both languages";
const SPRACHERKENNUNG_BESCHREIBUNG =
  "Switches the spoken language. Call it right away when the other party asks you to speak another language. Do not call it only because a short reply seems to be in another language. It runs silently in the background.";
const SPRACHEN = "af ar as ast az be bg bn bs ca cs da de el es et fi fil fr ga gl gu ha he hi hr hu hy id is it ja jv ka kk kn ko ky lb lt lv mi mk ml ms mt nl no pl pt ro ru sk sv ta tr uk vi yue zh".split(" ");
const SPRACHEN_MIT_EROEFFNUNG = ["de", "fr"];
const IGNORIER_WOERTER = ["mhm", "mhmm", "hm", "hmm", "mm", "aha", "ah", "ja", "jo", "jep", "yep", "yes", "yeah", "okay", "ok", "genau", "klar", "stimmt", "uh-huh", "right", "oui", "d’accord", "sí", "vale"];
const IGNORIER_SPRACHEN = ["de", "en", "fr", "es"];
const TTS_ZUSATZ = { speed: 1.2, gain_db: 9.6, optimize_streaming_latency: 3 };
const ASR_ZUSATZ = { quality: "high", provider: "scribe_realtime", user_input_audio_format: "pcm_22050" };
const HOECHSTDAUER_SEKUNDEN = 7200;
const AUFBEWAHRUNG = {
  "staging.json": { retention_days: 30, delete_transcript_and_pii: true, delete_audio: true },
  "produktion.json": { retention_days: -1, delete_transcript_and_pii: false, delete_audio: false },
};
const INIT_WEBHOOK = {
  url: "https://hermes-staging-erpv.onrender.com/webhooks/elevenlabs/init",
  request_headers: { "x-hermes-init-token": { env_var_label: "hermes_init_webhook_token" } },
};
const SCHUTZ_AN = ["sexual", "violence", "harassment", "self_harm", "profanity"];
const SCHUTZ_AUS = ["religion_or_politics", "medical_and_legal_information"];
const WERKZEUG_IDS = ["tool_8801m00mvv3zfxhbcwbszpvfg9ae", "tool_6601m0bpfeqme9ssbpw9z8qhreyy"];

function schluesselMitUnterstrich(wert, pfad = "") {
  if (wert === null || typeof wert !== "object") return [];
  return Object.entries(wert).flatMap(([schluessel, kind]) => {
    const hier = `${pfad}.${schluessel}`;
    return [...(schluessel.startsWith("_") ? [hier] : []), ...schluesselMitUnterstrich(kind, hier)];
  });
}

test("agents.json ordnet die Staging-ID staging.json und die Produktions-ID produktion.json zu, in der Form des CLI", () => {
  const text = readFileSync(ZUORDNUNG_PFAD, "utf8");
  assert.equal(text, JSON.stringify(ERWARTETE_ZUORDNUNG, null, CLI_EINRUECKUNG));
});

test("Im Agent-Ordner liegen genau die Dateien, die agents.json nennt, keine weitere Vorlage", () => {
  const ordner = agentDateiPfad("");
  const genannt = JSON.parse(readFileSync(ZUORDNUNG_PFAD, "utf8")).agents.map((eintrag) => basename(eintrag.config));
  const vorhanden = readdirSync(ordner);
  assert.deepEqual(vorhanden.sort(), genannt.sort());
});

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: reine Agent-Konfiguration ohne Hinweisfelder, ohne Umhuellung und mit eigenem Namen`, () => {
    const inhalt = ladeAgentDatei(datei);
    assert.deepEqual(Object.keys(inhalt).sort(), OBERSTE_SCHLUESSEL);
    assert.deepEqual(schluesselMitUnterstrich(inhalt), []);
    assert.equal(inhalt.name, ERWARTETE_NAMEN[datei]);
  });

  test(`${datei}: der Prompt beginnt mit der Regel zum ersten Satz und der Regel zu stillen Werkzeugen`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    assert.ok(prompt.startsWith(PROMPT_ANFANG), prompt.slice(0, PROMPT_ANFANG.length));
  });

  test(`${datei}: der Agent wechselt die Sprache erst auf Bitte`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    assert.ok(prompt.includes(SPRACHWECHSEL_NEU));
    assert.equal(prompt.includes(SPRACHWECHSEL_ALT), false);
  });

  test(`${datei}: eingebaute Werkzeuge ohne tool_config und ohne leeren Werkzeugton, Spracherkennung mit neuer Beschreibung`, () => {
    const eingebaut = agentKonfig(datei).agent.prompt.built_in_tools;
    assert.equal(eingebaut.language_detection.description, SPRACHERKENNUNG_BESCHREIBUNG);
    for (const [name, werkzeug] of Object.entries(eingebaut)) {
      assert.equal(Object.hasOwn(werkzeug, "tool_config"), false, name);
      assert.notEqual(werkzeug.tool_call_sound, null, name);
    }
  });

  test(`${datei}: genau die 60 angenommenen Sprachen, nur de und fr mit der Eroeffnung als erstem Satz`, () => {
    const presets = agentKonfig(datei).language_presets;
    assert.deepEqual(Object.keys(presets).sort(), [...SPRACHEN].sort());
    for (const sprache of SPRACHEN) {
      const erwartet = SPRACHEN_MIT_EROEFFNUNG.includes(sprache) ? { agent: { first_message: "{{eroeffnung}}" } } : { agent: {} };
      assert.deepEqual(presets[sprache].overrides, erwartet, sprache);
    }
  });

  test(`${datei}: Stimme, Sprecherwechsel und Spracherkennung tragen die Werte seit dem 12.12.`, () => {
    const konfig = agentKonfig(datei);
    for (const [feld, wert] of Object.entries(TTS_ZUSATZ)) assert.equal(konfig.tts[feld], wert, feld);
    assert.deepEqual(konfig.turn.interruption_ignore_terms, IGNORIER_WOERTER);
    assert.deepEqual(konfig.turn.interruption_ignore_term_languages, IGNORIER_SPRACHEN);
    assert.equal(konfig.turn.merge_with_default_ignore_terms, true);
    assert.equal(konfig.turn.soft_timeout_config.randomize_fillers, true);
    for (const [feld, wert] of Object.entries(ASR_ZUSATZ)) assert.equal(konfig.asr[feld], wert, feld);
  });

  test(`${datei}: keine feste Hoechstdauer von 600 s, und Gespraeche bleiben beim Anbieter so lange wie je Umgebung festgelegt`, () => {
    const inhalt = ladeAgentDatei(datei);
    assert.equal(inhalt.conversation_config.conversation.max_duration_seconds, HOECHSTDAUER_SEKUNDEN);
    const { retention_days, delete_transcript_and_pii, delete_audio } = inhalt.platform_settings.privacy;
    assert.deepEqual({ retention_days, delete_transcript_and_pii, delete_audio }, AUFBEWAHRUNG[datei]);
  });

  test(`${datei}: der Audio-Mitschnitt bleibt aus, record_voice ist genau false (Owner-Entscheidung O2: Wieder-Einschalten bleibt gesperrt)`, () => {
    assert.equal(ladeAgentDatei(datei).platform_settings?.privacy?.record_voice, false);
  });

  test(`${datei}: jede Inhalts-Schutzregel traegt Schwelle, Ausfuehrung und Folge, damit ein PATCH sie nicht verliert`, () => {
    const inhalt = ladeAgentDatei(datei).platform_settings.guardrails.content;
    assert.equal(inhalt.execution_mode, "streaming");
    assert.equal(inhalt.trigger_action.type, "end_call");
    const kategorien = Object.entries(inhalt.config);
    assert.ok(kategorien.length > 0);
    for (const [name, regel] of kategorien) assert.equal(regel.threshold, "medium", name);
  });

  test(`${datei}: Themen-Fokus und Schutz gegen Prompt-Injection sind an`, () => {
    const schutz = ladeAgentDatei(datei).platform_settings.guardrails;
    assert.equal(schutz.focus?.is_enabled, true);
    assert.equal(schutz.prompt_injection?.is_enabled, true);
  });

  test(`${datei}: Inhalts-Schutzregeln fuer Sexuelles, Gewalt, Belaestigung, Selbstverletzung und Beleidigung sind an, Religion/Politik und Medizin/Recht aus`, () => {
    const { content } = ladeAgentDatei(datei).platform_settings.guardrails;
    const kategorien = content.config;
    for (const name of SCHUTZ_AN) assert.equal(kategorien[name]?.is_enabled, true, name);
    for (const name of SCHUTZ_AUS) assert.equal(kategorien[name]?.is_enabled, false, name);
  });

  test(`${datei}: der Agent nimmt die Gespraechsdaten vom Init-Webhook an, sonst fehlen Eroeffnung und Auftrag`, () => {
    assert.equal(ladeAgentDatei(datei).platform_settings.overrides?.enable_conversation_initiation_client_data_from_webhook, true);
  });

  test(`${datei}: keine Sprache ersetzt den ersten Satz durch eine Uebersetzung, sonst fehlt die Offenlegung nach Art. 50 EU AI Act`, () => {
    for (const [sprache, preset] of Object.entries(agentKonfig(datei).language_presets)) {
      assert.equal(preset.first_message_translation ?? null, null, sprache);
    }
  });

  test(`${datei}: keine Sprache traegt eine eigene Stimme, sonst hoert der Angerufene beim Sprachwechsel eine andere Stimme`, () => {
    for (const [sprache, preset] of Object.entries(agentKonfig(datei).language_presets)) {
      assert.equal(preset.overrides?.tts?.voice_id ?? null, null, sprache);
    }
  });

  test(`${datei}: kein Geheimnis per Kennung und keine Werkzeugbeschreibung, nur die Werkzeug-IDs`, () => {
    const inhalt = ladeAgentDatei(datei);
    const text = JSON.stringify(inhalt);
    assert.equal(text.includes("secret_id"), false);
    assert.equal(Object.hasOwn(inhalt, "tools"), false);
    const { prompt } = inhalt.conversation_config.agent;
    assert.deepEqual(prompt.tool_ids, WERKZEUG_IDS);
    assert.equal(Object.hasOwn(prompt, "tools"), false);
  });
}

test("Nur staging.json traegt den Init-Webhook, mit Verweis auf das Geheimnis per Namen", () => {
  assert.deepEqual(ladeAgentDatei("staging.json").platform_settings.workspace_overrides, {
    conversation_initiation_client_data_webhook: INIT_WEBHOOK,
  });
  assert.equal(Object.hasOwn(ladeAgentDatei("produktion.json").platform_settings, "workspace_overrides"), false);
});

for (const name of WERKZEUG_NAMEN) {
  test(`tool_configs/${name}.json: die Werkzeugbeschreibung liegt als eigenes Objekt ohne Hinweisfelder vor`, () => {
    const werkzeug = ladeWerkzeug(name);
    assert.equal(werkzeug.name, name);
    assert.equal(werkzeug.type, "webhook");
    assert.equal(Object.hasOwn(werkzeug, "tool_config"), false);
    assert.equal(werkzeug.api_schema.url, `https://{{system__env_hermes_host}}/webhooks/elevenlabs/${name === "get_consult" ? "consult" : "lookup"}`);
    assert.deepEqual(schluesselMitUnterstrich(werkzeug), []);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, WERKZEUG_NAMEN, agentKonfig, ladeAgentDatei, ladeWerkzeug, werkzeugDateiPfad } from "../helpers/el-vorlage-variablen.mjs";

const EROEFFNUNG_VOM_SERVER = "{{eroeffnung}}";
const HOECHSTDAUER_SEKUNDEN = 7200;
const AUFBEWAHRUNG_TAGE = { "staging.json": -1, "produktion.json": 1 };
const INIT_WEBHOOK = {
  url: "https://hermes-staging-erpv.onrender.com/webhooks/elevenlabs/init",
  request_headers: { "x-hermes-init-token": { env_var_label: "hermes_init_webhook_token" } },
};
const SCHUTZ_AN = ["sexual", "violence", "harassment", "self_harm", "profanity"];
const SCHUTZ_AUS = ["religion_or_politics", "medical_and_legal_information"];

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: keine feste Hoechstdauer von 600 s, und ElevenLabs bewahrt Gespraeche ${AUFBEWAHRUNG_TAGE[datei]} Tage auf (-1 heisst unbegrenzt)`, () => {
    const inhalt = ladeAgentDatei(datei);
    assert.equal(inhalt.conversation_config.conversation.max_duration_seconds, HOECHSTDAUER_SEKUNDEN);
    assert.equal(inhalt.platform_settings.privacy.retention_days, AUFBEWAHRUNG_TAGE[datei]);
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

  test(`${datei}: in jeder Sprache ist der erste Satz die Eroeffnung vom Server, sonst fehlt die Offenlegung nach Art. 50 EU AI Act`, () => {
    const { agent, language_presets: presets } = agentKonfig(datei);
    assert.equal(agent.first_message, EROEFFNUNG_VOM_SERVER);
    for (const [sprache, preset] of Object.entries(presets)) {
      assert.equal(preset.overrides?.agent?.first_message ?? EROEFFNUNG_VOM_SERVER, EROEFFNUNG_VOM_SERVER, sprache);
      assert.equal(preset.first_message_translation ?? null, null, sprache);
    }
  });

  test(`${datei}: keine Sprache traegt eine eigene Stimme, sonst hoert der Angerufene beim Sprachwechsel eine andere Stimme`, () => {
    for (const [sprache, preset] of Object.entries(agentKonfig(datei).language_presets)) {
      assert.equal(preset.overrides?.tts?.voice_id ?? null, null, sprache);
    }
  });

  test(`${datei}: kein Geheimnis per Kennung`, () => {
    assert.equal(JSON.stringify(ladeAgentDatei(datei)).includes("secret_id"), false);
  });
}

test("Nur staging.json traegt den Init-Webhook, mit Verweis auf das Geheimnis per Namen", () => {
  assert.deepEqual(ladeAgentDatei("staging.json").platform_settings.workspace_overrides, {
    conversation_initiation_client_data_webhook: INIT_WEBHOOK,
  });
  assert.equal(Object.hasOwn(ladeAgentDatei("produktion.json").platform_settings, "workspace_overrides"), false);
});

const ABSCHNITTS_VERWEIS = /\bprompt section ([A-Z][A-Z ()_-]*[A-Z)])/g;
const ohneMarkdownKopf = (zeile) => zeile.replace(/^#+\s*/, "").trim();
const hatAbschnitt = (prompt, abschnitt) =>
  prompt.split("\n").map(ohneMarkdownKopf).some((zeile) => zeile.toUpperCase() === abschnitt || zeile.startsWith(`${abschnitt}:`));

for (const name of WERKZEUG_NAMEN) {
  for (const datei of AGENT_DATEIEN) {
    test(`${werkzeugDateiPfad(name, datei)}: die Werkzeugbeschreibung verweist auf keinen Abschnitt, den der Prompt in ${datei} nicht hat`, () => {
      const verweise = [...ladeWerkzeug(name, datei).description.matchAll(ABSCHNITTS_VERWEIS)].map((treffer) => treffer[1]);
      const prompt = agentKonfig(datei).agent.prompt.prompt;
      assert.deepEqual(
        verweise.filter((abschnitt) => !hatAbschnitt(prompt, abschnitt)),
        [],
        `der Agent aus ${datei} sucht den genannten Abschnitt vergeblich und weiss nicht, ob ${name} in diesem Anruf erlaubt ist`,
      );
    });
  }
}

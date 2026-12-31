import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { pinCallMitZeile, pinConfig, sendeAnrufstartKoerper } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();
const UMGEBUNG_VAR = "ELEVENLABS_ENVIRONMENT";

const umgebungIn = ({ config }) => config.voice.elevenLabsOutbound.environment;
const umgebungsFunde = ({ configFatalErrors }) =>
  configFatalErrors().filter((meldung) => meldung.includes(UMGEBUNG_VAR));

test("EL-UMGEBUNG e: config.js liest ELEVENLABS_ENVIRONMENT und meldet nur unbekannte Werte", async () => {
  const gesetzt = process.env.ELEVENLABS_ENVIRONMENT;
  try {
    delete process.env.ELEVENLABS_ENVIRONMENT;
    const ohne = await import("../../src/config.ts?el-umgebung-ohne");
    process.env.ELEVENLABS_ENVIRONMENT = "production";
    const production = await import("../../src/config.ts?el-umgebung-production");
    process.env.ELEVENLABS_ENVIRONMENT = "staging";
    const staging = await import("../../src/config.ts?el-umgebung-staging");
    process.env.ELEVENLABS_ENVIRONMENT = "Staging";
    const unbekannt = await import("../../src/config.ts?el-umgebung-unbekannt");

    assert.deepEqual([ohne, production, staging, unbekannt].map(umgebungIn), [
      "production",
      "production",
      "staging",
      "production",
    ]);
    assert.deepEqual([ohne, production, staging].flatMap(umgebungsFunde), []);
    assert.deepEqual(umgebungsFunde(unbekannt), [
      'ELEVENLABS_ENVIRONMENT="Staging" ist unbekannt (gueltig: production|staging).',
    ]);
  } finally {
    if (gesetzt === undefined) delete process.env.ELEVENLABS_ENVIRONMENT;
    else process.env.ELEVENLABS_ENVIRONMENT = gesetzt;
  }
});

async function inhaltAnElevenLabs({ umgebung, kostenprofil }) {
  const config = pinConfig();
  config.voice.elevenLabsOutbound.environment = umgebung;
  const koerper = await sendeAnrufstartKoerper({
    makeElevenLabsOutbound,
    consultAllowedForCall: () => false,
    config,
    call: { ...pinCallMitZeile(), costProfile: kostenprofil },
  });
  return koerper.conversation_initiation_client_data;
}

for (const { weg, kostenprofil } of [
  { weg: "Spielt Hermes den ersten Satz selbst ab", kostenprofil: "telnyx_outbound_el_convai" },
  { weg: "Wählt ElevenLabs den Anruf", kostenprofil: "telnyx_outbound_el_waehlt" },
])
  test(`EL-UMGEBUNG h: ${weg}, nennt der Gesprächsbeginn auf Staging die Umgebung staging und in Produktion keine`, async () => {
    const staging = await inhaltAnElevenLabs({ umgebung: "staging", kostenprofil });
    const production = await inhaltAnElevenLabs({ umgebung: "production", kostenprofil });

    assert.equal(staging.environment, "staging");
    assert.ok(production.dynamic_variables, "dynamic_variables fehlt in Produktion");
    assert.equal(Object.hasOwn(production, "environment"), false, "Schlüssel environment in Produktion");
  });

const TEXT_GESETZT = {
  METRIKEN_OTLP_URL: "  https://metriken.example.org/otlp  ",
  METRIKEN_OTLP_BENUTZER: " benutzer-1 ",
  METRIKEN_OTLP_TOKEN: " token-1 ",
  ELEVENLABS_INBOUND_SIP_USER: " sip-benutzer ",
  ELEVENLABS_INBOUND_SIP_PASSWORD: " sip-kennwort ",
  ELEVENLABS_INIT_WEBHOOK_TOKEN: " init-token ",
  RENDER_INSTANCE_ID: " srv-42 ",
};

async function configMit(werte, laden) {
  const vorher = Object.fromEntries(Object.keys(TEXT_GESETZT).map((name) => [name, process.env[name]]));
  try {
    for (const name of Object.keys(TEXT_GESETZT)) delete process.env[name];
    Object.assign(process.env, werte);
    return (await laden()).config;
  } finally {
    for (const [name, wert] of Object.entries(vorher)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  }
}

test("EL-UMGEBUNG f: Metrik-, SIP- und Instanz-Texte werden getrimmt uebernommen", async () => {
  const config = await configMit(TEXT_GESETZT, () => import("../../src/config.ts?text-gesetzt"));

  assert.deepEqual(
    [
      config.telemetry.telemetryOtlpUrl,
      config.telemetry.telemetryOtlpUser,
      config.telemetry.telemetryOtlpToken,
      config.telemetry.telemetryInstanceId,
      config.voice.elevenLabsInbound.sipUser,
      config.voice.elevenLabsInbound.sipPassword,
      config.voice.elevenLabsInbound.initWebhookToken,
    ],
    ["https://metriken.example.org/otlp", "benutzer-1", "token-1", "srv-42", "sip-benutzer", "sip-kennwort", "init-token"],
  );
});

test("EL-UMGEBUNG g: fehlende Metrik- und SIP-Texte sind leer, die Instanz heisst wie der Rechner", async () => {
  const config = await configMit({}, () => import("../../src/config.ts?text-leer"));

  assert.deepEqual(
    [
      config.telemetry.telemetryOtlpUrl,
      config.telemetry.telemetryOtlpUser,
      config.telemetry.telemetryOtlpToken,
      config.voice.elevenLabsInbound.sipUser,
      config.voice.elevenLabsInbound.sipPassword,
      config.voice.elevenLabsInbound.initWebhookToken,
    ],
    ["", "", "", "", "", ""],
  );
  assert.equal(config.telemetry.telemetryInstanceId, os.hostname());
});

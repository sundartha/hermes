import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, aufbau } from "../helpers/ausgehende-sperren.js";
import { vorspannInit } from "../helpers/vorspann-init-material.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const GENUG_ELEVENLABS_PLAETZE = "100";
const EINE_STIMME = "cqPdIo76zSHFDcSZpFov";

const FAELLE = [
  { name: "ohne", was: "ohne Sprachangabe" },
  { name: "de", was: "auf Deutsch", language: "de" },
  { name: "en", was: "auf Englisch", language: "en" },
  { name: "fr", was: "auf Franzoesisch", language: "fr" },
  { name: "es", was: "auf Spanisch", language: "es" },
];

let srv;

before(async () => {
  const seed = aufbau(FAELLE.map(({ name }) => ({ name, tenant: kontingentSaat() })));
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...BASIS_ENV,
      ...vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id)),
      FAKE_ORIGINATE: "false",
      ELEVENLABS_PLAETZE: GENUG_ELEVENLABS_PLAETZE,
    },
    seed,
  });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

for (const { name, was, language } of FAELLE) {
  test(`Ein Anruf ${was} spricht mit der einen Hermes-Stimme`, GRENZE, async () => {
    const inhalt = await vorspannInit(srv, `sub-${name}`, { language });
    assert.equal(inhalt.conversation_config_override.tts.voice_id, EINE_STIMME);
  });
}

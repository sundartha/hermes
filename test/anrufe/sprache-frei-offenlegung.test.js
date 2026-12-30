import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BEGRUESSUNG_BESTAND, begruessungAus } from "../../src/i18n/eingang.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, aufbau } from "../helpers/ausgehende-sperren.js";
import { vorspannInit } from "../helpers/vorspann-init-material.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const GENUG_ELEVENLABS_PLAETZE = "100";
const DE_NUMMER = "+4915112345678";
const ES_NUMMER = "+34612345678";
const FR_NUMMER = "+33612345678";

const KI_HINWEIS = { englisch: /\bAI\b/, deutsch: /\bKI\b/, franzoesisch: /\bIA\b/ };
const GRUSS = {
  englisch: begruessungAus(null).kopf,
  deutsch: begruessungAus(BEGRUESSUNG_BESTAND.vorbefuellt.de).kopf,
};

const FAELLE = [
  { name: "es-de", was: "Spanisch ohne Uebersetzung, deutsche Nummer", to: DE_NUMMER, language: "es", hoert: "englisch" },
  { name: "es-es", was: "Spanisch ohne Uebersetzung, spanische Nummer", to: ES_NUMMER, language: "es", hoert: "englisch" },
  { name: "es-fr", was: "Spanisch ohne Uebersetzung, franzoesische Nummer", to: FR_NUMMER, language: "es", hoert: "englisch" },
  { name: "ohne-es", was: "keine Sprache angegeben, spanische Nummer", to: ES_NUMMER, hoert: "englisch" },
  { name: "de-es", was: "Deutsch, spanische Nummer", to: ES_NUMMER, language: "de", hoert: "deutsch" },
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

for (const { name, was, to, language, hoert } of FAELLE) {
  test(`${was}: der Angerufene hoert Begruessung und KI-Hinweis auf ${hoert}`, GRENZE, async () => {
    const inhalt = await vorspannInit(srv, `sub-${name}`, { to, language });
    const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;

    assert.ok(gesagt.startsWith(GRUSS[hoert]), `Begruessung nicht auf ${hoert}: ${gesagt}`);
    assert.ok(gesagt.includes(`Inhaber ${name}`), `der Auftraggeber wird nicht genannt: ${gesagt}`);
    for (const [sprache, hinweis] of Object.entries(KI_HINWEIS))
      assert.equal(hinweis.test(gesagt), sprache === hoert, `KI-Hinweis nur auf ${hoert} erwartet, geprueft auf ${sprache}: ${gesagt}`);
  });
}

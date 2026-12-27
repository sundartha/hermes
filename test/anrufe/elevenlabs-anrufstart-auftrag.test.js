import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, anrufeVon, aufbau } from "../helpers/ausgehende-sperren.js";
import { AGENT_DATEIEN } from "../helpers/el-vorlage-variablen.mjs";
import { OBJECTIVE, materialMitAgentDatei, vorspannInit } from "../helpers/vorspann-init-material.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const GENUG_ELEVENLABS_PLAETZE = "100";

const VERBOTE = ["nicht vor 10 Uhr", "hoechstens 40 Euro", "keine Anzahlung zusagen"];
const CONSTRAINTS = VERBOTE.join(", ");
const KONTEXT = {
  summary: "Der Auftraggeber braucht einen Herrenhaarschnitt vor seiner Reise am Freitag.",
  recipient_relationship: "Stammkunde seit drei Jahren, Duzen ist ueblich",
  desired_outcome: "ein fest zugesagter Termin am Donnerstagvormittag",
};
const BRIEFING_KERN = "Petra schneidet ihm seit Jahren die Haare, bezahlt wird immer bar, und er kommt lieber vormittags.";
const BRIEFING = `Aus dem bisherigen Chat: ${BRIEFING_KERN}`;
const SPIELRAUM = "Termin an jedem Werktag zwischen 9 und 12 Uhr, bis 60 Euro";
const REIHENFOLGE = "zuerst Donnerstagvormittag, sonst Freitag, sonst naechste Woche";

const { mandate: MANDAT_TEXTE, boundaries: GRENZEN } = LOCALES.en.prompt;
const ohneListenstrich = (satz) => satz.replace(/^-\s+/, "");
const VORRANG_DER_VERBOTE = MANDAT_TEXTE.constraintsPrecedence.trim();
const BUCHEN_OHNE_MANDAT = ohneListenstrich(GRENZEN.noBooking);
const BUCHEN_MIT_MANDAT = ohneListenstrich(GRENZEN.noBookingWithMandate);

const NICHTS_ZUSAGEN = "You may agree to this yourself: nothing.";
const SPIELRAUM_ZUSAGEN = "You may agree to this yourself: Termin an jedem Werktag zwischen 9 und 12 Uhr, bis 60 Euro";

const AUFTRAEGE = [
  {
    name: "ohne-zusatz",
    was: "ohne Verbote und Mandat hoert der Agent keinen Vorrang von Verboten und darf nichts fest zusagen",
    auftrag: {},
    liest: [],
    liestNicht: [VORRANG_DER_VERBOTE, BUCHEN_MIT_MANDAT],
    liestJeDatei: { "staging.json": [NICHTS_ZUSAGEN], "produktion.json": [BUCHEN_OHNE_MANDAT] },
    variablen: { constraints: "" },
  },
  {
    name: "verbote",
    was: "jedes Verbot des Auftraggebers erreicht den Agenten, samt Vorrang vor dem Spielraum",
    auftrag: { constraints: CONSTRAINTS },
    liest: [...VERBOTE, VORRANG_DER_VERBOTE],
  },
  {
    name: "kontext",
    was: "Wunschergebnis und Beziehung zum Angerufenen erreichen den Agenten",
    auftrag: { context: KONTEXT },
    liest: [KONTEXT.desired_outcome, KONTEXT.recipient_relationship],
  },
  {
    name: "briefing",
    was: "der Hintergrund aus dem Chat erreicht den Agenten",
    auftrag: { briefing: BRIEFING },
    liest: [BRIEFING_KERN],
  },
  {
    name: "spielraum",
    was: "mit Spielraum darf der Agent selbst zusagen und liest nicht zugleich das Gegenteil",
    auftrag: { mandate: { decide_freely: SPIELRAUM } },
    liest: [SPIELRAUM],
    liestNicht: [BUCHEN_OHNE_MANDAT, NICHTS_ZUSAGEN],
    liestJeDatei: { "staging.json": [SPIELRAUM_ZUSAGEN], "produktion.json": [BUCHEN_MIT_MANDAT] },
  },
  ...[
    { name: "mandat", zusatz: {}, was: "der Agent bekommt genau Spielraum, Ausweich-Reihenfolge und Buchungs-Grenze" },
    { name: "mandat-altfeld", zusatz: { on_out_of_scope: "accept_best" }, was: "das entfallene Feld on_out_of_scope aendert am Mandat des Agenten nichts" },
  ].map(({ name, zusatz, was }) => ({
    name,
    was,
    auftrag: { mandate: { decide_freely: SPIELRAUM, fallback_order: REIHENFOLGE, ...zusatz } },
    liest: [SPIELRAUM, REIHENFOLGE],
    variablen: { mandate: `${SPIELRAUM} ${REIHENFOLGE}\n${BUCHEN_MIT_MANDAT}` },
    gespeichert: { mandate: { decide_freely: SPIELRAUM, fallback_order: REIHENFOLGE } },
  })),
];

let srv;

before(async () => {
  const seed = aufbau(AUFTRAEGE.map(({ name }) => ({ name, tenant: kontingentSaat() })));
  srv = await starteHermesAufPglite({
    env: {
      ...BASIS_ENV,
      ...vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id)),
      FAKE_ORIGINATE: "false",
      ASSISTANT_CONTEXT_ENABLED: "true",
      ELEVENLABS_PLAETZE: GENUG_ELEVENLABS_PLAETZE,
    },
    seed,
  });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

for (const { name, was, auftrag, liest, liestNicht = [], liestJeDatei = {}, variablen = {}, gespeichert = auftrag } of AUFTRAEGE) {
  test(`Auftrag am Telefon: ${was}`, GRENZE, async () => {
    const inhalt = await vorspannInit(srv, `sub-${name}`, auftrag);

    for (const datei of AGENT_DATEIEN) {
      const material = materialMitAgentDatei(inhalt, datei).toLowerCase();
      for (const satz of [OBJECTIVE, ...liest, ...(liestJeDatei[datei] ?? [])])
        assert.ok(material.includes(satz.toLowerCase()), `${datei}: "${satz}" erreicht den Agenten nicht. Er liest: ${material}`);
      for (const satz of liestNicht)
        assert.ok(!material.includes(satz.toLowerCase()), `${datei}: der Agent liest "${satz}", obwohl der Auftrag das nicht hergibt. Er liest: ${material}`);
    }
    for (const [variable, wert] of Object.entries(variablen)) assert.equal(inhalt.dynamic_variables[variable], wert, variable);

    const [anruf, ...weitere] = await anrufeVon(srv, name);
    assert.deepEqual(weitere, [], "genau ein Anruf entsteht");
    for (const [feld, wert] of Object.entries(gespeichert)) assert.deepEqual(anruf[feld], wert, `${feld} steht am Anruf`);
  });
}

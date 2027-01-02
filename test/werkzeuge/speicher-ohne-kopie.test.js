import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const pruefe = regelMeldungen("hermes-speicher/ohne-kopie");
const SPEICHER = ["src/store/speicher-aufbau.ts", "src/anrufdaten/anruf-felder.ts", "src/kundendaten/handy-verbinden.ts", "src/anrufdaten/rueckfrage.ts", "src/consult/rueckfrage-lesen.ts", "src/posteingang/abruf-sql.ts", "src/anrufe/fristen-sql.ts", "src/nummern/plattform-nutzung.ts"];
const AUSSERHALB = ["src/boot.js", "test/helpers/inbound-router-harness.js"];
const MELDUNG = /Datenbank ist der einzige Ort für Kundendaten/;
const VERBOTEN = [
  "hydrate",
  "hydrateTenant",
  "hydratedCostCents",
  "hydratedMicroCents",
  "save",
  "flush",
  "flushChain",
  "flushNow",
  "einreihen",
  "drainFlushes",
  "letzterFlushGelungen",
  "lastFlushError",
  "load",
  "requireState",
  "zustandNachladen",
];
const ERLAUBT = ["speichern", "schreibvorgaengeAbwarten", "kostenCentAusZeile", "mikroCentAusZeile", "geladen"];

const FORMEN = {
  Funktion: (name) => `export function ${name}() { return 1; }`,
  Eigenschaft: (name, zeile) => `export const speicher${zeile} = { ${name}: () => 1 };`,
  Aufruf: (name, zeile) => `export const ergebnis${zeile} = (speicher) => speicher.${name}();`,
};
const FAELLE = [...VERBOTEN, ...ERLAUBT].flatMap((name) => Object.keys(FORMEN).map((form) => ({ name, form })));
const QUELLTEXT = FAELLE.map(({ name, form }, zeile) => `${FORMEN[form](name, zeile)}\n`).join("");
const VERBOTENE_FAELLE = VERBOTEN.flatMap((name) => Object.keys(FORMEN).map((form) => `${name} als ${form}`));

async function gemeldeteFaelle(datei) {
  const zeilen = (await pruefe(datei, QUELLTEXT)).filter((meldung) => MELDUNG.test(meldung.message)).map((meldung) => meldung.line);
  return [...new Set(zeilen)].sort((links, rechts) => links - rechts).map((zeile) => FAELLE[zeile - 1]).map(({ name, form }) => `${name} als ${form}`);
}

for (const datei of SPEICHER) {
  test(`In ${datei} ist jeder Name für Gesamtladen oder Sammelschreiben rot, als Funktion, Eigenschaft und Aufruf; Namen für einzelnes Schreiben und Umrechnen bleiben erlaubt`, async () => {
    assert.deepEqual(await gemeldeteFaelle(datei), VERBOTENE_FAELLE);
  });
}

for (const datei of AUSSERHALB) {
  test(`Außerhalb des Speichers sind dieselben Namen frei, etwa in ${datei}`, async () => {
    assert.deepEqual(await gemeldeteFaelle(datei), []);
  });
}

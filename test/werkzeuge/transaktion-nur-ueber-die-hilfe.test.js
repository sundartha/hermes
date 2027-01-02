import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const NENNT_DIE_HILFE = /BEGIN.*inEigenerTransaktion/;
const pruefe = regelMeldungen("hermes-transaktion/nur-ueber-die-hilfe");

async function meldungen(datei, anweisung) {
  const gefunden = await pruefe(datei, `export const oeffne = (client) => client.query(${anweisung});\n`);
  return gefunden.map(({ message }) => message);
}

for (const [datei, anweisung] of [
  ["src/betrieb/webhook-zustellung.ts", '"BEGIN"'],
  ["src/anrufe/anruf-anspruch-sql.ts", '"BEGIN"'],
  ["src/anrufdaten/anruf-felder.ts", '"BEGIN"'],
  ["src/kundendaten/handy-verbinden.ts", '"BEGIN"'],
  ["src/anrufdaten/rueckfrage.ts", '"BEGIN"'],
  ["src/consult/rueckfrage-lesen.ts", '"BEGIN"'],
  ["src/posteingang/abruf-sql.ts", '"BEGIN"'],
  ["src/anrufe/fristen-sql.ts", '"BEGIN"'],
  ["src/nummern/plattform-nutzung.ts", '"BEGIN"'],
  ["src/billing/widerruf-ablage.ts", '"BEGIN"'],
  ["src/kundenkonto/web-auth.ts", '"BEGIN"'],
  ["src/betrieb/tagessummen-sql.ts", '"BEGIN"'],
  ["src/elevenlabs/tts/satz-ablage.ts", '"BEGIN"'],
  ["src/store/speicher-aufbau.ts", "`BEGIN`"],
  ["src/store/speicher-aufbau.ts", '"begin"'],
  ["src/store/speicher-aufbau.ts", '"BEGIN ISOLATION LEVEL SERIALIZABLE"'],
  ["src/store/speicher-aufbau.ts", '"START TRANSACTION"'],
])
  test(`Lint lehnt eine von Hand geoeffnete Transaktion ab und nennt die Hilfe: ${anweisung} in ${datei}`, async () => {
    const gefunden = await meldungen(datei, anweisung);
    assert.equal(gefunden.length, 1, `genau eine Meldung, bekam: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0], NENNT_DIE_HILFE);
  });

for (const [datei, anweisung, grund] of [
  ["src/db/im-mandanten-arbeit.ts", '"BEGIN"', "dort steht die Hilfe selbst"],
  ["src/db/migrate.ts", '"BEGIN"', "Migrationen steuern ihre Transaktion selbst"],
  ["src/store/speicher-aufbau.ts", '"SELECT id FROM anruf_frist WHERE art = \'beginn\'"', "der Beginn eines Anrufs ist keine Transaktion"],
])
  test(`Lint laesst ${anweisung} in ${datei} zu: ${grund}`, async () => {
    assert.deepEqual(await meldungen(datei, anweisung), []);
  });

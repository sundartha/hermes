import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: WURZEL });
const MELDUNG = /BEGIN.*inEigenerTransaktion/;

const sende = (anweisung) => `export const oeffne = (client) => client.query(${anweisung});\n`;

async function meldungen(datei, anweisung) {
  const [ergebnis] = await eslint.lintText(sende(anweisung), { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], datei);
  return ergebnis.messages.filter((meldung) => MELDUNG.test(meldung.message)).map((meldung) => meldung.message);
}

for (const [datei, anweisung] of [
  ["src/store/webhook-zustellung.js", '"BEGIN"'],
  ["src/store/anruf-anspruch-sql.ts", '"BEGIN"'],
  ["src/store/zustand/mandant.ts", '"BEGIN"'],
  ["src/billing/widerruf-ablage.ts", '"BEGIN"'],
  ["src/kundenkonto/web-auth.js", '"BEGIN"'],
  ["src/store/pg.js", "`BEGIN`"],
  ["src/store/pg.js", '"begin"'],
  ["src/store/pg.js", '"BEGIN ISOLATION LEVEL SERIALIZABLE"'],
  ["src/store/pg.js", '"START TRANSACTION"'],
])
  test(`Lint lehnt eine von Hand geoeffnete Transaktion ab und nennt die Hilfe: ${anweisung} in ${datei}`, async () => {
    const gefunden = await meldungen(datei, anweisung);
    assert.equal(gefunden.length, 1, `Meldungen mit Verweis auf inEigenerTransaktion: ${JSON.stringify(gefunden)}`);
  });

for (const [datei, anweisung, grund] of [
  ["src/db/im-mandanten-arbeit.ts", '"BEGIN"', "dort steht die Hilfe selbst"],
  ["src/db/migrate.js", '"BEGIN"', "Migrationen steuern ihre Transaktion selbst"],
  ["src/store/pg.js", '"SELECT id FROM anruf_frist WHERE art = \'beginn\'"', "der Beginn eines Anrufs ist keine Transaktion"],
])
  test(`Lint laesst ${anweisung} in ${datei} zu: ${grund}`, async () => {
    assert.deepEqual(await meldungen(datei, anweisung), []);
  });

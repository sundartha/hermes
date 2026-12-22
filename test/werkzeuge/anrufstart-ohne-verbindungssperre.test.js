import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

import * as speicher from "../../src/store.js";
import { createPgPoolRunner } from "../../src/store/pg-runner.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes/wort-nur-in";
const NAME = "sitzungssperre";
const ANSPRUCH = "src/store/anruf-anspruch-sql.ts";
const ROUTE = "src/routes/api-calls.ts";
const LEITUNGSPLAETZE = "src/store/leitungsplaetze-pg.js";
const START_SPERRE = "src/store/start-sperre.js";
const MIGRATION = "src/db/migrate.js";
const UNERREICHBARE_DATENBANK = "postgres://niemand@127.0.0.1:1/keine";

const sql = (text) => `export const SQL = \`${text}\`;\n`;

async function sitzungssperren(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], `${datei}: ${quelltext}`);
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL && meldung.message.startsWith(`${NAME}:`));
}

test("Anrufstart ohne Verbindungssperre: die Datei der Mandantensperre auf der Verbindung ist geloescht", () => {
  assert.equal(existsSync(join(WURZEL, "src/store/anruf-sperre-pg.js")), false);
});

for (const [datei, text] of [
  [ANSPRUCH, "SELECT pg_advisory_lock($1, hashtext($2))"],
  [ROUTE, "SELECT pg_advisory_lock($1, hashtext($2))"],
  [ANSPRUCH, "SELECT pg_advisory_unlock($1, hashtext($2))"],
  [LEITUNGSPLAETZE, "SELECT pg_advisory_unlock_all()"],
])
  test(`Anrufstart ohne Verbindungssperre: Lint lehnt eine Sperre, die an der Sitzung haengt, in ${datei} ab (${text})`, async () => {
    assert.equal((await sitzungssperren(datei, sql(text))).length, 1);
  });

for (const [datei, text] of [
  [ANSPRUCH, "SELECT pg_advisory_xact_lock($1, hashtext($2))"],
  [LEITUNGSPLAETZE, "SELECT pg_advisory_xact_lock(2665, 1)"],
  [START_SPERRE, "SELECT pg_advisory_unlock($1, $2)"],
  [MIGRATION, "SELECT pg_advisory_unlock($1, $2)"],
])
  test(`Anrufstart ohne Verbindungssperre: Lint laesst ${text} in ${datei} zu (Transaktionssperre bzw. Start- und Migrationssperre)`, async () => {
    assert.deepEqual(await sitzungssperren(datei, sql(text)), []);
  });

test("Anrufstart ohne Verbindungssperre: der Speicher bietet weder mitAnrufSperre noch einen eigenen Warteplatz-Weg an", () => {
  assert.equal("mitAnrufSperre" in speicher, false);
  assert.equal("belegenWartend" in speicher.leitungsplaetze, false);
  assert.equal("belegenWartend" in speicher.makeLeitungsplaetze(), false);
  assert.equal("belegenWartend" in speicher.makePostgresLeitungsplaetze({ withClient: async () => null }), false);
});

test("Anrufstart ohne Verbindungssperre: der Pool-Runner gibt Verbindungen nur auf Zeit heraus, keine gehaltene", async () => {
  const { runner, close } = await createPgPoolRunner(UNERREICHBARE_DATENBANK);
  try {
    assert.deepEqual(Object.keys(runner), ["withClient"]);
  } finally {
    await close();
  }
});

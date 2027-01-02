import assert from "node:assert/strict";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { echteDatenbank, hauptversionLautSquawk, POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { skriptLauf } from "./skript-lauf.js";

const SPEICHERSTART = 'await (await import("./src/store/eingang.ts")).oeffneSpeicher(); process.exit(0);';
const ZEITGRENZE_MS = 120_000;
const VERSIONSTEILER = 10_000;
const NICHT_ERREICHBAR = "postgres://postgres@127.0.0.1:1/postgres";
const KONTEXT_OHNE_WIRKUNG = { diagnostic: () => undefined, skip: () => undefined, after: () => undefined };

async function speicherStarten(adresse) {
  const umgebung = kindUmgebung({ NODE_ENV: "test", ...pgSpeicherUmgebung(adresse) });
  const lauf = await skriptLauf("Speicherstart", [process.execPath, "--input-type=module", "-e", SPEICHERSTART], { cwd: ROOT, env: umgebung });
  assert.equal(lauf.status, 0, lauf.ausgabe);
}

test("Echtes Postgres: Hauptversion wie in tools/basis/squawk.toml, der Speicher startet zweimal auf derselben Datenbank", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query("SHOW server_version_num");
  assert.equal(Math.floor(Number(rows[0].server_version_num) / VERSIONSTEILER), hauptversionLautSquawk());
  await speicherStarten(db.adresse);
  await speicherStarten(db.adresse);
  const tabellen = await verbindung.query("SELECT count(*)::int AS anzahl FROM pg_tables WHERE schemaname = 'public'");
  assert.ok(tabellen.rows[0].anzahl > 0);
});

test("Echtes Postgres: ist die Adresse in der Umgebung gesetzt, aber nicht erreichbar, scheitert der Test statt zu überspringen", async () => {
  const vorher = process.env[POSTGRES_VARIABLE];
  process.env[POSTGRES_VARIABLE] = NICHT_ERREICHBAR;
  try {
    await assert.rejects(echteDatenbank(KONTEXT_OHNE_WIRKUNG), { code: "ECONNREFUSED" });
  } finally {
    if (vorher === undefined) delete process.env[POSTGRES_VARIABLE];
    else process.env[POSTGRES_VARIABLE] = vorher;
  }
});

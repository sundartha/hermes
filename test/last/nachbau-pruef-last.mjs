import { writeFileSync } from "node:fs";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";

const ERGEBNIS = "LAST_ERGEBNIS=";
const ABRUFE = 20;
const VERSCHIEDENE = 15;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
  SELECT $1, id, $1, 'inbound', 'completed', now()::text, now()::text, now()::text FROM tenant ORDER BY id LIMIT 1`;

const DEADLOCK = "40P01";
const TRENN_VERSUCHE = 150;
const TRENN_PAUSE_SQL = "SELECT pg_sleep(0.1)";
const TRENNEN_SQL = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
  WHERE datname = current_database() AND usename = current_user AND backend_type = 'client backend' AND pid <> pg_backend_pid()`;

const [, , auftragText, ...k6Argumente] = process.argv;
const { hermes, datenbank, kennung, anrufe, anweisungen, fremdeAnweisungen, rechenMs, kundenwert, abbrueche = 0, deadlock = false, sperreMs = 0, trenneMessung = false } = JSON.parse(auftragText);

function alsHermes(adresse) {
  const url = new URL(adresse);
  url.username = "hermes";
  return url.href;
}

const mitZweien = (arbeit) => mitVerbindung(datenbank, (eine) => mitVerbindung(datenbank, (andere) => arbeit(eine, andere)));
const sperre = (verbindung, nummer) => verbindung.query(`SELECT pg_advisory_xact_lock(${nummer})`);

async function verklemme(eine, andere) {
  await eine.query("BEGIN");
  await andere.query("BEGIN");
  await sperre(eine, 1);
  await sperre(andere, 2);
  const ausgaenge = await Promise.allSettled([
    sperre(eine, 2).finally(() => eine.query("COMMIT")),
    sperre(andere, 1).finally(() => andere.query("COMMIT")),
  ]);
  const gescheitert = ausgaenge.filter(({ status }) => status === "rejected").map(({ reason }) => reason.code);
  if (gescheitert.join() !== DEADLOCK) throw new Error(`genau eine Transaktion sollte am Deadlock scheitern, war: ${gescheitert.join()}`);
}

async function lassWarten(haelt, wartet) {
  await haelt.query("BEGIN");
  await sperre(haelt, 1);
  const wartende = sperre(wartet, 1);
  await haelt.query(`SELECT pg_sleep(${sperreMs} / 1000.0)`);
  await haelt.query("COMMIT");
  await wartende;
}

async function trenneAndere(verwaltung) {
  for (let versuch = 0; versuch < TRENN_VERSUCHE; versuch += 1) {
    const { rowCount } = await verwaltung.query(TRENNEN_SQL);
    if (rowCount > 0) return rowCount;
    await verwaltung.query(TRENN_PAUSE_SQL);
  }
  return 0;
}

await mitVerbindung(datenbank, async (verwaltung) => {
  for (let nummer = 0; nummer < anrufe; nummer += 1) {
    const { rowCount } = await verwaltung.query(ANRUF_SQL, [`${kennung}-${nummer}`]);
    if (rowCount !== 1) throw new Error("kein Mandant in der Datenbank, der Anruf ist nicht entstanden");
  }
  await verwaltung.query("SELECT 1 AS verwaltung;".repeat(fremdeAnweisungen));
  await verwaltung.query("SELECT pg_sleep(0.5) AS verwaltung");
});

await mitVerbindung(alsHermes(datenbank), async (rolle) => {
  await rolle.query("SELECT 1 AS last;".repeat(anweisungen));
  for (let spalten = 1; spalten <= VERSCHIEDENE; spalten += 1) await rolle.query(`SELECT ${"1, ".repeat(spalten)}2 AS verschieden`);
  await rolle.query(`DO $$ BEGIN
    PERFORM '${kundenwert}';
    WHILE clock_timestamp() < statement_timestamp() + interval '${rechenMs} ms' LOOP END LOOP;
  END $$`);
});

if (abbrueche > 0) await mitVerbindung(datenbank, (verwaltung) => verwaltung.query("BEGIN; ROLLBACK;".repeat(abbrueche)));
if (deadlock) await mitZweien(verklemme);
if (sperreMs > 0) await mitZweien(lassWarten);
const getrennteVerbindungen = trenneMessung ? await mitVerbindung(datenbank, trenneAndere) : undefined;

for (let abruf = 0; abruf < ABRUFE; abruf += 1) await (await abrufMitFrist(`${hermes}/healthz`)).arrayBuffer();

writeFileSync(k6Argumente.find((argument) => argument.startsWith(ERGEBNIS)).slice(ERGEBNIS.length), JSON.stringify({ getrennteVerbindungen }));

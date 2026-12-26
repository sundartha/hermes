import { writeFileSync } from "node:fs";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";

const ERGEBNIS = "LAST_ERGEBNIS=";
const ABRUFE = 20;
const VERSCHIEDENE = 15;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
  SELECT $1, id, $1, 'inbound', 'completed', now()::text, now()::text, now()::text FROM tenant ORDER BY id LIMIT 1`;

const [, , auftragText, ...k6Argumente] = process.argv;
const { hermes, datenbank, kennung, anrufe, anweisungen, fremdeAnweisungen, rechenMs, kundenwert } = JSON.parse(auftragText);

function alsHermes(adresse) {
  const url = new URL(adresse);
  url.username = "hermes";
  return url.href;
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

for (let abruf = 0; abruf < ABRUFE; abruf += 1) await (await abrufMitFrist(`${hermes}/healthz`)).arrayBuffer();

writeFileSync(k6Argumente.find((argument) => argument.startsWith(ERGEBNIS)).slice(ERGEBNIS.length), "{}");

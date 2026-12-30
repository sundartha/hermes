import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { neueHermesDatenbank, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const TOKEN = { HERMES_DEPLOY_TOKEN: "fremdschluessel-indizes-deploy-token-mindestens-32" };
const MIGRATION_ENDUNG = "_fremdschluessel_indizes_ohne_transaktion";
const ABGEBROCHENER_INDEX = "account_tenant_idx";
const INDEX_NAMEN = [
  ABGEBROCHENER_INDEX,
  "anruf_ki_kosten_tenant_idx",
  "anruf_ki_offen_tenant_idx",
  "anruf_kosten_tenant_idx",
  "anruf_suche_kosten_tenant_idx",
  "calendar_event_tenant_idx",
  "number_assignment_number_idx",
  "number_assignment_tenant_idx",
  "provisioning_job_number_idx",
  "session_sub_idx",
  "session_tenant_idx",
];
const KONTEN_ANLEGEN = `INSERT INTO account (sub, email, tenant_id)
  VALUES ('konto-1', 'eins@test.invalid', 'k-zwei-konten'), ('konto-2', 'zwei@test.invalid', 'k-zwei-konten')`;

const FREMDSCHLUESSEL_SQL = `SELECT f.conrelid::regclass::text || '(' ||
    (SELECT string_agg(a.attname, ', ' ORDER BY s.stelle)
       FROM unnest(f.conkey) WITH ORDINALITY AS s(spalte, stelle)
       JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = s.spalte) || ')' AS schluessel,
    EXISTS (SELECT 1 FROM pg_index x
      WHERE x.indrelid = f.conrelid AND x.indisvalid AND x.indpred IS NULL
        AND x.indnkeyatts >= cardinality(f.conkey)
        AND (x.indkey::int2[])[0:cardinality(f.conkey) - 1] @> f.conkey) AS hat_index
  FROM pg_constraint f
  WHERE f.contype = 'f' AND f.connamespace = 'public'::regnamespace
  ORDER BY 1`;
const INDIZES_SQL = `SELECT c.relname AS name, c.oid::text AS oid, x.indisvalid AS gueltig
  FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid
  WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) ORDER BY c.relname`;
const EINTRAEGE_SQL =
  "SELECT count(*)::int AS anzahl FROM schema_migrations WHERE right(name, length($1::text)) = $1::text";
const EINTRAG_ENTFERNEN_SQL =
  "DELETE FROM schema_migrations WHERE right(name, length($1::text)) = $1::text";

async function jederFremdschluesselHatEinenIndex(abfrage) {
  const { rows } = await abfrage(FREMDSCHLUESSEL_SQL);
  assert.ok(rows.length > 0, "die Datenbank hat Fremdschlüssel");
  assert.deepEqual(
    rows.filter((zeile) => !zeile.hat_index).map((zeile) => zeile.schluessel),
    [],
    "Fremdschlüssel ohne gültigen Index auf ihren Spalten: Suchen und Löschen darüber liest die ganze Tabelle",
  );
}

async function indizes(abfrage) {
  return (await abfrage(INDIZES_SQL, [INDEX_NAMEN])).rows;
}

async function migrationEinmalEingetragen(abfrage) {
  const { rows } = await abfrage(EINTRAEGE_SQL, [MIGRATION_ENDUNG]);
  assert.equal(
    rows[0].anzahl,
    1,
    `schema_migrations trägt die Migration …${MIGRATION_ENDUNG} genau einmal`,
  );
}

async function healthzStatus(hermes) {
  return (await abrufMitFrist(`${hermes.localUrl}/healthz`)).status;
}

async function gestartetUndGestoppt(adresse) {
  const hermes = await starteHermesAufEchtemPostgres(adresse, TOKEN);
  try {
    return await healthzStatus(hermes);
  } finally {
    await hermes.stop();
  }
}

test(
  "auf einer leeren Datenbank hat jeder Fremdschlüssel einen gültigen Index, der mit seinen Spalten beginnt",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    await jederFremdschluesselHatEinenIndex((text, werte) => db.query(text, werte));
  },
);

test(
  "startet Hermes ein zweites Mal auf derselben Datenbank, bleiben die Indizes der Fremdschlüssel dieselben und die Migration einmal eingetragen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    let hermes = await starteHermesAufTestdatenbank();
    t.after(() => hermes.stop());
    const abfrage = (text, werte) => hermes.sql(text, werte);
    const vorher = await indizes(abfrage);
    assert.deepEqual(
      vorher.map((index) => index.name),
      INDEX_NAMEN,
      "der erste Start legt die Indizes der Fremdschlüssel an",
    );
    await migrationEinmalEingetragen(abfrage);

    hermes = await hermes.neustart();
    assert.equal(await healthzStatus(hermes), HTTP_OK);
    assert.deepEqual(
      await indizes(abfrage),
      vorher,
      "der zweite Start baut keinen Index neu (gleiche oid)",
    );
    await migrationEinmalEingetragen(abfrage);
  },
);

test(
  "ist der erste Lauf mitten im Anlegen abgebrochen, ersetzt der nächste Start den ungültigen Index und legt die fehlenden an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verbindung = await db.verbinden();
    const abfrage = (text, werte) => verbindung.query(text, werte);
    for (const name of INDEX_NAMEN) await abfrage(`DROP INDEX IF EXISTS ${name}`);
    await abfrage(EINTRAG_ENTFERNEN_SQL, [MIGRATION_ENDUNG]);
    await abfrage("INSERT INTO tenant (id, status) VALUES ('k-zwei-konten', 'active')");
    await abfrage(KONTEN_ANLEGEN);
    await assert.rejects(
      abfrage(`CREATE UNIQUE INDEX CONCURRENTLY ${ABGEBROCHENER_INDEX} ON account (tenant_id)`),
      { code: "23505" },
    );
    assert.deepEqual(
      (await indizes(abfrage)).map(({ name, gueltig }) => ({ name, gueltig })),
      [{ name: ABGEBROCHENER_INDEX, gueltig: false }],
      "nach dem Abbruch steht nur ein ungültiger Index da",
    );

    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    await jederFremdschluesselHatEinenIndex(abfrage);
    await migrationEinmalEingetragen(abfrage);
  },
);

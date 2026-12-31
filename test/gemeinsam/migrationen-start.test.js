import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 90_000;
const PLATTFORM_MANDANT = "owner";
const KONTO_SUB = "konto-vor-der-versionstabelle";
const KONTO_EMAIL_GROSS = "Inhaber@Beispiel.Test";
const KONTO_EMAIL_KLEIN = "inhaber@beispiel.test";

async function heutigeVersionen() {
  const { db } = await makePgTestStore();
  return versionen(db);
}

async function kontenZaehlen(verbindung) {
  const { rows } = await verbindung.query("SELECT count(*)::int AS anzahl FROM account");
  return rows[0].anzahl;
}

async function startenUndHealthzLesen(adresse) {
  const prozess = await starteHermesAufEchtemPostgres(adresse, {
    HERMES_DEPLOY_TOKEN: "s1-migrationen-start-deploy-token-mindestens-32",
  });
  try {
    return (await abrufMitFrist(`${prozess.localUrl}/healthz`)).status;
  } finally {
    await prozess.stop();
  }
}

function kontoAnlegen(verbindung, email) {
  return verbindung.query("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [
    KONTO_SUB,
    email,
    PLATTFORM_MANDANT,
  ]);
}

async function imMandantenbereich(verbindung, abfrage) {
  await verbindung.query("BEGIN");
  try {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [
      PLATTFORM_MANDANT,
    ]);
    return await verbindung.query(abfrage, [PLATTFORM_MANDANT]);
  } finally {
    await verbindung.query("COMMIT");
  }
}

async function versionen(verbindung) {
  const { rows } = await verbindung.query("SELECT version::text AS version FROM schema_migrations ORDER BY schema_migrations.version");
  return rows.map(({ version }) => version);
}

async function gestarteteDatenbankMitKonto(t, email) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  await startenUndHealthzLesen(db.adresse);
  const verbindung = await db.verbinden();
  await kontoAnlegen(verbindung, email);
  return { db, verbindung };
}

test(
  "S3: Datenbank mit Konten, aber ohne schema_migrations, wird übernommen, Konten bleiben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorbereitet = await gestarteteDatenbankMitKonto(t, KONTO_EMAIL_KLEIN);
    if (!vorbereitet) return;
    const { db, verbindung } = vorbereitet;
    await verbindung.query("DROP TABLE schema_migrations");
    const kontenVorher = await kontenZaehlen(verbindung);
    assert.equal(kontenVorher, 1);

    assert.equal(await startenUndHealthzLesen(db.adresse), HTTP_OK);

    assert.deepEqual(await versionen(verbindung), await heutigeVersionen(), "jede Migration ist mit ihrer Version eingetragen");
    assert.equal(await kontenZaehlen(verbindung), kontenVorher);
  },
);

test(
  "[NIE1] Nachzüge und Grunddaten laufen bei jedem Start weiter: Groß-E-Mail wird klein, gelöschte Einstellungen kehren zurück",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorbereitet = await gestarteteDatenbankMitKonto(t, KONTO_EMAIL_GROSS);
    if (!vorbereitet) return;
    const { db, verbindung } = vorbereitet;
    await imMandantenbereich(verbindung, "DELETE FROM settings WHERE tenant_id = $1");

    assert.equal(await startenUndHealthzLesen(db.adresse), HTTP_OK);

    const konto = await verbindung.query("SELECT email FROM account WHERE sub = $1", [KONTO_SUB]);
    assert.equal(konto.rows[0].email, KONTO_EMAIL_KLEIN);
    const einstellungen = await imMandantenbereich(
      verbindung,
      "SELECT 1 FROM settings WHERE tenant_id = $1",
    );
    assert.equal(einstellungen.rows.length, 1);
  },
);

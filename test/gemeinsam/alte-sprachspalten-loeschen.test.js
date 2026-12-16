import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./echtes-postgres.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const NAMENSENDE = "_alte_sprachspalten_loeschen";
const ZIFFERN_DER_NUMMER = 4;
const MANDANT = "mandant-alte-sprachspalten";
const NUMMER = "num_alte_sprachspalten";
const SPRACHSPALTEN = Object.freeze([
  { tabelle: "settings", spalte: "language", wert: "fr" },
  { tabelle: "number", spalte: "language", wert: "es" },
  { tabelle: "tenant", spalte: "default_language", wert: "it" },
]);
const BLEIBENDE_SPALTEN = Object.freeze([
  "call.language",
  "call.language_explicit",
  "tenant.cancellation_mail_language",
]);

async function starten(adresse) {
  const prozess = await starteHermesAufEchtemPostgres(adresse, {
    HERMES_DEPLOY_TOKEN: "alte-sprachspalten-loeschen-deploy-token-mindestens-32",
  });
  try {
    return (await abrufMitFrist(`${prozess.localUrl}/healthz`)).status;
  } finally {
    await prozess.stop();
  }
}

async function spaltenVorhanden(verbindung, paare) {
  const { rows } = await verbindung.query(
    `SELECT table_name || '.' || column_name AS spalte FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name || '.' || column_name = ANY($1::text[])
      ORDER BY 1`,
    [paare],
  );
  return rows.map((zeile) => zeile.spalte);
}

const sprachspaltenVorhanden = (verbindung) =>
  spaltenVorhanden(verbindung, SPRACHSPALTEN.map(({ tabelle, spalte }) => `${tabelle}.${spalte}`));

async function migrationen(verbindung) {
  const { rows } = await verbindung.query(
    "SELECT version::text AS version, name, checksum FROM schema_migrations ORDER BY schema_migrations.version",
  );
  return rows;
}

async function eintraegeDieserMigration(verbindung) {
  return (await migrationen(verbindung)).filter((zeile) => zeile.name.endsWith(NAMENSENDE));
}

function pruefeGenauEinEintrag(eintraege) {
  assert.equal(
    eintraege.length,
    1,
    `schema_migrations enthält genau eine Zeile, deren Name auf ${NAMENSENDE} endet: ${JSON.stringify(eintraege)}`,
  );
  const [{ version, name }] = eintraege;
  assert.match(name, new RegExp(`^\\d{${ZIFFERN_DER_NUMMER}}${NAMENSENDE}$`));
  assert.equal(version, String(Number(name.slice(0, ZIFFERN_DER_NUMMER))), "die Version ist die Nummer des Namens");
}

async function gestarteteDatenbank(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  assert.equal(await starten(db.adresse), HTTP_OK);
  return { db, verbindung: await db.verbinden() };
}

async function migrationVergessen(verbindung) {
  const eintraege = await eintraegeDieserMigration(verbindung);
  pruefeGenauEinEintrag(eintraege);
  await verbindung.query("DELETE FROM schema_migrations WHERE version = $1", [eintraege[0].version]);
}

async function sprachspaltenWiederAnlegen(verbindung, spalten) {
  for (const { tabelle, spalte } of spalten) {
    await verbindung.query(`ALTER TABLE ${tabelle} ADD COLUMN IF NOT EXISTS ${spalte} TEXT`);
  }
}

async function zeilenMitWertenAnlegen(verbindung) {
  await verbindung.query(
    "INSERT INTO tenant (id, status, country, cancellation_mail_language, default_language) VALUES ($1, 'active', 'FR', 'fr', 'it')",
    [MANDANT],
  );
  await verbindung.query("BEGIN");
  await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
  await verbindung.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data, language)
     VALUES ($1, 'Agentin Alt', 'Bonjour.', false, false, false, false, false, 'fr')`,
    [MANDANT],
  );
  await verbindung.query(
    "INSERT INTO number (id, tenant_id, provider, status, e164, country, language) VALUES ($1, $2, 'telnyx', 'active', '+33612345678', 'FR', 'es')",
    [NUMMER, MANDANT],
  );
  await verbindung.query("COMMIT");
}

async function uebrigeWerte(verbindung) {
  const mandant = await verbindung.query("SELECT country, cancellation_mail_language FROM tenant WHERE id = $1", [MANDANT]);
  const einstellungen = await verbindung.query("SELECT agent_name FROM settings WHERE tenant_id = $1", [MANDANT]);
  const nummer = await verbindung.query("SELECT e164, country FROM number WHERE id = $1", [NUMMER]);
  return { mandant: mandant.rows, einstellungen: einstellungen.rows, nummer: nummer.rows };
}

async function gespeicherteSprachwerte(verbindung) {
  const werte = [];
  for (const { tabelle, spalte } of SPRACHSPALTEN) {
    const schluessel = tabelle === "settings" ? "tenant_id" : "id";
    const kennung = tabelle === "number" ? NUMMER : MANDANT;
    const { rows } = await verbindung.query(`SELECT ${spalte} AS wert FROM ${tabelle} WHERE ${schluessel} = $1`, [kennung]);
    werte.push(rows[0]?.wert);
  }
  return werte;
}

test(
  "Abnahme 3 und 1: leere Datenbank wird bis zum Löschen aufgebaut, die drei Sprachspalten fehlen und die Migration steht genau einmal in schema_migrations",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await gestarteteDatenbank(t);
    if (!bereit) return;
    pruefeGenauEinEintrag(await eintraegeDieserMigration(bereit.verbindung));
    assert.deepEqual(await sprachspaltenVorhanden(bereit.verbindung), [], "die drei alten Sprachspalten gibt es nicht mehr");
    assert.deepEqual(await spaltenVorhanden(bereit.verbindung, BLEIBENDE_SPALTEN), [...BLEIBENDE_SPALTEN].sort());
  },
);

test(
  "Abnahme 1 und 2: Stand vor dem Löschen mit Werten fr, es und it in allen drei Spalten startet, die Spalten verschwinden, alle übrigen Werte bleiben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await gestarteteDatenbank(t);
    if (!bereit) return;
    const { db, verbindung } = bereit;
    const vorher = await migrationen(verbindung);
    await migrationVergessen(verbindung);
    await sprachspaltenWiederAnlegen(verbindung, SPRACHSPALTEN);
    await zeilenMitWertenAnlegen(verbindung);
    assert.deepEqual(await gespeicherteSprachwerte(verbindung), SPRACHSPALTEN.map(({ wert }) => wert));
    const uebrigeVorher = await uebrigeWerte(verbindung);
    assert.deepEqual(uebrigeVorher, {
      mandant: [{ country: "FR", cancellation_mail_language: "fr" }],
      einstellungen: [{ agent_name: "Agentin Alt" }],
      nummer: [{ e164: "+33612345678", country: "FR" }],
    });

    assert.equal(await starten(db.adresse), HTTP_OK);

    assert.deepEqual(await sprachspaltenVorhanden(verbindung), [], "die Migration löscht die drei Sprachspalten samt Werten");
    assert.deepEqual(await uebrigeWerte(verbindung), uebrigeVorher);
    assert.deepEqual(await spaltenVorhanden(verbindung, BLEIBENDE_SPALTEN), [...BLEIBENDE_SPALTEN].sort());
    pruefeGenauEinEintrag(await eintraegeDieserMigration(verbindung));
    assert.deepEqual(
      (await migrationen(verbindung)).map(({ version, name }) => ({ version, name })),
      vorher.map(({ version, name }) => ({ version, name })),
    );
  },
);

test(
  "Abnahme 4: ein zweiter Start läuft ohne Fehler und ändert schema_migrations nicht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await gestarteteDatenbank(t);
    if (!bereit) return;
    const { db, verbindung } = bereit;
    const erste = await migrationen(verbindung);
    pruefeGenauEinEintrag(await eintraegeDieserMigration(verbindung));
    assert.equal(await starten(db.adresse), HTTP_OK);
    assert.deepEqual(await migrationen(verbindung), erste);
    assert.deepEqual(await sprachspaltenVorhanden(verbindung), []);
  },
);

test(
  "Abnahme 1: fehlt eine der drei Spalten schon vorher, läuft die Migration trotzdem durch und löscht die beiden anderen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await gestarteteDatenbank(t);
    if (!bereit) return;
    const { db, verbindung } = bereit;
    await migrationVergessen(verbindung);
    const ohneNummernsprache = SPRACHSPALTEN.filter(({ tabelle }) => tabelle !== "number");
    await sprachspaltenWiederAnlegen(verbindung, ohneNummernsprache);
    assert.deepEqual(await sprachspaltenVorhanden(verbindung), ["settings.language", "tenant.default_language"]);

    assert.equal(await starten(db.adresse), HTTP_OK);

    assert.deepEqual(await sprachspaltenVorhanden(verbindung), []);
    pruefeGenauEinEintrag(await eintraegeDieserMigration(verbindung));
  },
);

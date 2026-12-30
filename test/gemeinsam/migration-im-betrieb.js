import assert from "node:assert/strict";
import { cpSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { adresseMitTls, KENNWORT } from "../last/lastdatenbank-welt.js";
import { migrationenStarten } from "../pg-helpers.js";
import { mitVerbindung } from "./postgres-datenbank.js";
import { neuerTempOrdner } from "./temp-ordner.mjs";

const MIGRATIONEN = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));

export const HERMES = "hermes";

export const alsVerwalter = (server, arbeit, datenbank) => mitVerbindung(server.verwaltung(datenbank), arbeit);

export const legeAnmeldungAn = (server, name, rollenrecht) =>
  alsVerwalter(server, (verwaltung) => verwaltung.query(`CREATE ROLE ${name} LOGIN NOSUPERUSER NOBYPASSRLS ${rollenrecht} PASSWORD '${KENNWORT}'`));

export async function legeDatenbankAn(server, datenbank, { anmeldung = HERMES, vorlage = "template1" } = {}) {
  await alsVerwalter(server, (verwaltung) => verwaltung.query(`CREATE DATABASE ${datenbank} OWNER ${anmeldung} TEMPLATE ${vorlage}`));
  return adresseMitTls(server, datenbank, { rolle: anmeldung });
}

export const starte = (adresse, ordner) => mitVerbindung(adresse, (verbindung) => migrationenStarten({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }, ordner));

export function migrationsordnerOhne(fehlt) {
  const ordner = join(neuerTempOrdner(), "migrations");
  cpSync(MIGRATIONEN, ordner, { recursive: true });
  for (const name of readdirSync(ordner).filter(fehlt)) rmSync(join(ordner, name));
  return ordner;
}

async function bisMigrationWartetAuf(verwaltung, tabelle, lauf) {
  let fertig = false;
  lauf.finally(() => {
    fertig = true;
  });
  let wartet = false;
  while (!fertig && !wartet) {
    const { rows } = await verwaltung.query("SELECT 1 FROM pg_locks WHERE relation = $1::regclass AND NOT granted", [tabelle]);
    wartet = rows.length > 0;
  }
  assert.ok(wartet, `die Migration wartet auf ${tabelle}, solange Hermes dort arbeitet, war: ${await Promise.race([lauf, "läuft"])}`);
}

const ergebnisVon = (arbeit) => arbeit.then(() => "gelungen", (fehler) => fehler.message);

export function waehrendDieMigrationWartet(server, { datenbank, adresse, mandant, zuerst, wartetAuf, danach }) {
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("BEGIN");
    await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
    await verbindung.query(zuerst);
    const lauf = ergebnisVon(starte(adresse));
    await alsVerwalter(server, (verwaltung) => bisMigrationWartetAuf(verwaltung, wartetAuf, lauf), datenbank);
    const hermes = await ergebnisVon(danach(verbindung));
    await verbindung.query("COMMIT");
    return { hermes, migration: await lauf };
  });
}

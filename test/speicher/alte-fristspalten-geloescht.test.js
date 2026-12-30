import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { legeMandantAn, migrationenStarten, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_fristspalten";
const ANRUF = "call_fristspalten";
const INSTANZ = "instanz-a";
const ABGEHOBEN = "2026-12-30T10:00:00.000Z";
const LEASE_BIS = "2099-01-01T00:00:00.000Z";

test("Die Fristen eines Anrufs stehen nur noch in anruf_frist: call und vorspann_zustand haben keine Spalte frist_* mehr", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await migrationenStarten(db);
  const { rows } = await db.query(
    `SELECT table_name || '.' || column_name AS spalte FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('call', 'vorspann_zustand') AND starts_with(column_name, 'frist_') ORDER BY 1`,
  );
  assert.deepEqual(rows.map((zeile) => zeile.spalte), []);
});

test("Nichts gleicht anruf_frist mehr mit alten Spalten ab: die vier Funktionen und zwei Trigger dafür gibt es nicht mehr", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await migrationenStarten(db);
  const { rows } = await db.query(
    `SELECT 'Funktion ' || proname AS rest FROM pg_proc
      WHERE proname IN ('anruf_frist_spiegel', 'anruf_frist_vorspann_spiegel', 'anruf_frist_vorspann_uebernehmen', 'anruf_frist_uebernehmen')
     UNION ALL
     SELECT 'Trigger ' || tgname FROM pg_trigger WHERE tgname IN ('anruf_frist_spiegel', 'anruf_frist_vorspann_spiegel')
     ORDER BY 1`,
  );
  assert.deepEqual(rows.map((zeile) => zeile.rest), []);
});

const FRISTEN = [
  { art: "abfrage", faellig_um: "2026-12-30T10:01:00.000Z", lease_bis: null, versuche: 1 },
  { art: "beginn", faellig_um: ABGEHOBEN, lease_bis: null, versuche: 0 },
  { art: "elBein", faellig_um: "2026-12-30T10:02:00.000Z", lease_bis: null, versuche: 2 },
  { art: "geld", faellig_um: "2026-12-30T10:03:00.000Z", lease_bis: LEASE_BIS, versuche: 3 },
  { art: "hoechstdauer", faellig_um: "2026-12-30T10:05:00.000Z", lease_bis: LEASE_BIS, versuche: 3 },
  { art: "klingel", faellig_um: "2026-12-30T10:06:00.000Z", lease_bis: null, versuche: 0 },
  { art: "uebergabe", faellig_um: "2026-12-30T10:07:00.000Z", lease_bis: null, versuche: 0 },
  { art: "wiedergabe", faellig_um: "2026-12-30T10:08:00.000Z", lease_bis: LEASE_BIS, versuche: 1 },
].map((frist) => ({ ...frist, tenant_id: MANDANT, instanz: INSTANZ }));

const ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const LOESCHENDE_MIGRATION = "_alte_fristspalten_loeschen.sql";
const nummer = (name) => Number(name.split("_")[0]);

function kopieBis(t, gehoertDazu) {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  fs.cpSync(ORDNER, ordner, { recursive: true });
  const namen = fs.readdirSync(ordner).filter((name) => name.endsWith(".sql"));
  const loeschende = namen.filter((name) => name.endsWith(LOESCHENDE_MIGRATION));
  assert.equal(loeschende.length, 1, `src/db/migrations braucht genau eine Migration *${LOESCHENDE_MIGRATION}, gefunden: ${loeschende.length}`);
  for (const name of namen) if (!gehoertDazu(nummer(name), nummer(loeschende[0]))) fs.rmSync(path.join(ordner, name));
  return ordner;
}

const ordnerVorUndMitLoeschung = (t) => ({
  vorher: kopieBis(t, (eigene, loeschende) => eigene < loeschende),
  mitLoeschung: kopieBis(t, (eigene, loeschende) => eigene <= loeschende),
});

async function laufenderAnrufMitAllenFristen(db) {
  await legeMandantAn(db, MANDANT);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s, instanz)
      VALUES ($1, $2, 'tok', 'outbound', 'active', $3, $3, 300, $4)`,
    [ANRUF, MANDANT, ABGEHOBEN, INSTANZ],
  );
  await db.query(
    "INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ($1, $2, 'tok', 'Guten Tag', $3)",
    [ANRUF, MANDANT, LEASE_BIS],
  );
  for (const { art, faellig_um: faelligUm, lease_bis: leaseBis, versuche } of FRISTEN) {
    await db.query(
      `INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, lease_bis = EXCLUDED.lease_bis, versuche = EXCLUDED.versuche`,
      [ANRUF, art, MANDANT, faelligUm, leaseBis, versuche, INSTANZ],
    );
  }
}

test("Ein laufender Anruf behält beim Löschen der alten Spalten alle acht Fristen mit Zeitpunkt, Lease und Versuchen", async (t) => {
  const { vorher, mitLoeschung } = ordnerVorUndMitLoeschung(t);
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await migrationenStarten(db, vorher);
  await laufenderAnrufMitAllenFristen(db);

  await migrationenStarten(db, mitLoeschung);

  const { rows } = await db.query(
    `SELECT art, faellig_um, lease_bis, versuche::int AS versuche, tenant_id, instanz FROM anruf_frist WHERE call_id = $1 ORDER BY art COLLATE "C"`,
    [ANRUF],
  );
  const iso = (zeitpunkt) => zeitpunkt && zeitpunkt.toISOString();
  assert.deepEqual(rows.map((zeile) => ({ ...zeile, faellig_um: iso(zeile.faellig_um), lease_bis: iso(zeile.lease_bis) })), FRISTEN);
});

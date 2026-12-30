import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { migrationenStarten } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const versionVon = (name) => Number(name.split("_")[0]);

export async function datenbankVorDemAusrollen(t, letzteMigrationDavor, datenbankOeffnen = neueTestdatenbank) {
  const davor = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-davor-"));
  t.after(() => fs.rmSync(davor, { recursive: true, force: true }));
  fs.cpSync(ORDNER, davor, { recursive: true });
  for (const name of fs.readdirSync(davor)) if (versionVon(name) > letzteMigrationDavor) fs.rmSync(path.join(davor, name));
  const db = await datenbankOeffnen();
  await migrationenStarten(db, davor);
  return db;
}

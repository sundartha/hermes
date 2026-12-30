import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { neueHermesDatenbank, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ABBILD_VARIABLE = "HERMES_TESTDATENBANK_ABBILD";
const KIND_ROLLE = "hermes_dienst";

const MARKER_SAAT_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING code`;

async function saeeMarker(db, marker) {
  const { id, code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt } = marker;
  const werte = [id ?? `otg_${code}`, code, firstSeenAt, lastSeenAt, lastAttemptAt ?? null, reportedAt ?? null, deliveredChannels ?? null, closedAt ?? null];
  const { rows } = await db.query(MARKER_SAAT_SQL, werte);
  if (rows.length !== 1) throw new Error(`Ausfallmarker ${code} nicht gesät`);
}

async function abbildMitMarkern(outageAlerts, ordner) {
  const db = await neueHermesDatenbank();
  for (const marker of outageAlerts) await saeeMarker(db, marker);
  await db.exec(`CREATE ROLE ${KIND_ROLLE} NOLOGIN`);
  const datei = path.join(ordner, "abbild-mit-ausfall.tar");
  const abzug = await db.dumpDataDir("none");
  fs.writeFileSync(datei, Buffer.from(await abzug.arrayBuffer()));
  return datei;
}

export async function starteHermesAufTestdatenbankMitAusfallVorab({ seed, env = {}, ...optionen }) {
  const { outageAlerts = [], ...bestand } = seed;
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-7235-ausfall-"));
  const aufraeumen = () => fs.rmSync(ordner, { recursive: true, force: true });
  try {
    const abbild = await abbildMitMarkern(outageAlerts, ordner);
    const srv = await starteHermesAufTestdatenbank({ ...optionen, seed: bestand, env: { ...env, [ABBILD_VARIABLE]: abbild } });
    const stoppen = srv.stop;
    srv.stop = () => stoppen().finally(aufraeumen);
    return srv;
  } catch (fehler) {
    aufraeumen();
    throw fehler;
  }
}

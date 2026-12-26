import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BOOTSTRAP_TENANT_ID, migrationenStarten } from "../pg-helpers.js";
import { neuePglite } from "../pglite-helfer.js";

const GRENZE = { timeout: 120_000 };
const ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const LETZTE_MIGRATION_DAVOR = 20261225174700;
const versionVon = (name) => Number(name.split("_")[0]);

const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, 'token-' || $1, 'outbound', $3, 'telnyx', '2026-12-26T04:00:00.000Z', '2026-12-26T04:00:05.000Z', 7200)`;
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  VALUES ($1, $2, $3, now() + interval '12 minutes', $4)`;
const AUFLEGEN_SQL = "INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um) VALUES ($1, $2, 'telnyx', $3, $4, now())";
const BELEGT_SQL = "SELECT call_id, anbieter, richtung FROM leitungsplatz WHERE ablauf_um > now() ORDER BY call_id, anbieter";
const DREIZEHN_MINUTEN_VERGEHEN_SQL = "UPDATE leitungsplatz SET ablauf_um = ablauf_um - interval '13 minutes'";

async function datenbankDerVorgaengerfassung(t) {
  const davor = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-davor-"));
  t.after(() => fs.rmSync(davor, { recursive: true, force: true }));
  fs.cpSync(ORDNER, davor, { recursive: true });
  for (const name of fs.readdirSync(davor)) if (versionVon(name) > LETZTE_MIGRATION_DAVOR) fs.rmSync(path.join(davor, name));
  const db = await neuePglite();
  await migrationenStarten(db, davor);
  return db;
}

const belegt = async (db) => (await db.query(BELEGT_SQL)).rows.map((zeile) => `${zeile.call_id} ${zeile.anbieter} ${zeile.richtung}`);

test("9012 Ausrollen: beim Umstellen bleiben die Plaetze laufender Anrufe und offener Leitungen ohne Ablauf belegt, Plaetze ohne beides werden frei, wartende Anrufe behalten ihre Frist", GRENZE, async (t) => {
  const db = await datenbankDerVorgaengerfassung(t);
  const lege = async (id, { status, plaetze = [], richtung = "ausgehend", offen = [] }) => {
    if (status) await db.query(ANRUF_SQL, [id, BOOTSTRAP_TENANT_ID, status]);
    for (const anbieter of plaetze) await db.query(PLATZ_SQL, [id, anbieter, BOOTSTRAP_TENANT_ID, richtung]);
    for (const [leitung, weg] of offen) await db.query(AUFLEGEN_SQL, [leitung, weg, id, BOOTSTRAP_TENANT_ID]);
  };
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  await lege("a_laeuft", { status: "active", plaetze: ["elevenlabs", "telnyx"] });
  await lege("b_leitung_offen", { status: "completed", plaetze: ["elevenlabs", "telnyx"], offen: [["cc_b", "callControl"]] });
  await lege("c_platz_schon_verfallen", { status: "completed", offen: [["cc_c", "callControl"]] });
  await lege("d_eingehend_schon_verfallen", { status: "completed", offen: [["CA_d", "texml"]] });
  await lege("e_beendet", { status: "completed", plaetze: ["elevenlabs", "telnyx"] });
  await lege("f_ohne_anruf", { plaetze: ["telnyx"] });
  await lege("g_wartet", { status: "active", plaetze: ["warteschlange"], richtung: "wartend" });

  await migrationenStarten(db);

  const bleibt = [
    "a_laeuft elevenlabs ausgehend",
    "a_laeuft telnyx ausgehend",
    "b_leitung_offen elevenlabs ausgehend",
    "b_leitung_offen telnyx ausgehend",
    "c_platz_schon_verfallen telnyx ausgehend",
    "d_eingehend_schon_verfallen telnyx eingehend",
  ];
  assert.deepEqual(await belegt(db), [...bleibt, "g_wartet warteschlange wartend"], "nach dem Umstellen halten nur laufende Anrufe, offene Leitungen und Wartende einen Platz");
  await db.query(DREIZEHN_MINUTEN_VERGEHEN_SQL);
  assert.deepEqual(await belegt(db), bleibt, "nach 13 Minuten ist nur die Frist des wartenden Anrufs abgelaufen");
});
